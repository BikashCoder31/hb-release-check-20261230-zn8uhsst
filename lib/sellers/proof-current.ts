import { Buffer } from 'node:buffer';
import {
  getRestoredProof,
  getSellerProof,
  putSellerProof,
  readProofBytes,
  type SellerProofBindings,
} from './proof-storage';

const unavailable = () => new Error('Protected document unavailable.');
export const proofUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

export function copyKey(original: string, copy: string) {
  if (
    !proofUuid(copy) ||
    !/^private\/seller-documents\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/.test(
      original,
    )
  )
    throw unavailable();
  return (
    original.slice(0, original.lastIndexOf('/') + 1) +
    'copy-' +
    copy +
    '-hbproof1'
  );
}

export interface Activation {
  copy: string;
  previous: string | null;
  digest: string;
  proposal: string;
}
const activationPair = `SELECT id,action,actor_id AS actor,next_json AS payload,command_result_json AS receipt,
  request_id AS request,created_at AS at FROM audit_logs WHERE subject_type='seller_document' AND subject_id=?
  AND action IN ('proof.activated.saved','proof.activated') ORDER BY created_at DESC,id DESC LIMIT 2`;

export async function readProofSelection(db: D1Database, id: string) {
  // Only a saved activation can change the source. Failed, pending or
  // cancelled operations never cause the reader to use an older object.
  // A missing event or receipt in a partial restore must not cause a fallback.
  const pair = await db.prepare(activationPair).bind(id).all<{
    id: string;
    actor: string | null;
    action: string;
    payload: string;
    receipt: string;
    request: string;
    at: number;
  }>();
  if (!pair.results.length)
    return {
      active: null,
      guard: { sql: `NOT EXISTS(${activationPair})`, values: [id] },
    };
  const row = pair.results.find((r) => r.action === 'proof.activated.saved');
  const command = pair.results.find((r) => r.action === 'proof.activated');
  if (
    !row ||
    !command ||
    command.at !== row.at ||
    command.actor !== row.actor ||
    !proofUuid(row.request) ||
    command.request !== row.request ||
    JSON.parse(command.receipt)?.id !== row.id
  )
    throw unavailable();
  const data: Activation = JSON.parse(row.payload);
  if (
    !proofUuid(row.id) ||
    !proofUuid(data.copy) ||
    !proofUuid(data.proposal) ||
    (data.previous !== null && !proofUuid(data.previous)) ||
    !/^[a-f0-9]{64}$/.test(data.digest)
  )
    throw unavailable();
  // An open request is newer than the active pair. Pin the pair separately
  // so a partial restore during the copy cannot change the selected source.
  return {
    active: {
      id: row.id,
      copy: data.copy,
      previous: data.previous,
      digest: data.digest,
      proposal: data.proposal,
    },
    guard: {
      sql: `(SELECT COUNT(*) FROM (${activationPair}) AS selected
        WHERE at=? AND HEX(request)=HEX(?) AND HEX(COALESCE(actor,''))=HEX(?)
          AND ((action='proof.activated.saved' AND id=? AND HEX(payload)=HEX(?))
          OR (action='proof.activated' AND id=? AND HEX(receipt)=HEX(?))))=2`,
      values: [
        id,
        row.at,
        row.request,
        row.actor ?? '',
        row.id,
        row.payload,
        command.id,
        command.receipt,
      ],
    },
  };
}

export async function activeProof(db: D1Database, id: string) {
  return (await readProofSelection(db, id)).active;
}

async function sha(bytes: Uint8Array<ArrayBuffer>) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString(
    'hex',
  );
}

// A decision covers both file bytes and the originally submitted payout
// details. Bind them to the database identity, regardless of the copy name.
export async function checkedProof(
  object: Awaited<ReturnType<typeof getSellerProof>>,
  original: string,
  mime: string,
) {
  if (!object) throw unavailable();
  const metadata = object.customMetadata ?? {};
  if (
    typeof metadata !== 'object' ||
    Array.isArray(metadata) ||
    Object.values(metadata).some((v) => typeof v !== 'string')
  )
    throw unavailable();
  let bytes: Uint8Array<ArrayBuffer>;
  if ('key' in object) {
    if (object.key !== original) throw unavailable();
    bytes = await readProofBytes(object);
  } else bytes = object.body;
  const entries = Object.keys(metadata)
    .sort()
    .map((k) => [k, metadata[k]]);
  const digest = await sha(
    new TextEncoder().encode(
      JSON.stringify([
        'proof-copy-v1',
        original,
        mime,
        await sha(bytes),
        entries,
      ]),
    ),
  );
  return { bytes, metadata, digest };
}

/** A candidate can be used only if the live and restored keys both open
 * the complete file and all its submitted details. This never selects it. */
export async function writeCheckedProofCopy(
  bindings: SellerProofBindings,
  bucket: R2Bucket,
  original: string,
  mime: string,
  copy: string,
  file: Awaited<ReturnType<typeof checkedProof>>,
) {
  const target = copyKey(original, copy);
  if (await bucket.head(target)) throw unavailable();
  await putSellerProof(
    bindings,
    bucket,
    target,
    file.bytes.slice().buffer,
    { httpMetadata: { contentType: mime }, customMetadata: file.metadata },
    true,
  );
  for (const open of [getSellerProof, getRestoredProof]) {
    const check = await checkedProof(
      await open(bindings, bucket, target, mime),
      original,
      mime,
    );
    if (check.digest !== file.digest) throw unavailable();
  }
  return target;
}

/** Called only after the original document authorization. The copy selector
 * must continue working even while maintenance and recovery are paused. */
export async function getCurrentSellerProof(
  db: D1Database,
  id: string,
  bindings: SellerProofBindings,
  bucket: R2Bucket,
  original: string,
  mime: string,
) {
  const active = await activeProof(db, id);
  const object = await getSellerProof(
    bindings,
    bucket,
    active ? copyKey(original, active.copy) : original,
    mime,
  );
  if (
    active &&
    (!object ||
      'key' in object ||
      (await checkedProof(object, original, mime)).digest !== active.digest)
  )
    throw unavailable();
  const after = await activeProof(db, id);
  if (
    after?.id !== active?.id ||
    after?.copy !== active?.copy ||
    after?.digest !== active?.digest
  )
    throw unavailable();
  return object;
}
