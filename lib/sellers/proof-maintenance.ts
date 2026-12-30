import { Buffer } from 'node:buffer';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { nativeCommandProvenance } from '../operations/native-form-health';
import { offerGuard } from '../products/offer-support';
import { commandReceipt } from '../workflows/contracts';
import { maximumDocumentBytes } from './application';
import {
  activeProof,
  checkedProof,
  copyKey,
  proofUuid,
  readProofSelection,
  writeCheckedProofCopy,
  type Activation,
} from './proof-current';
import {
  getSellerProof,
  proofKeyUse,
  proofRecoverySetup,
  recoverySamplesMatch,
  verifyProofRecovery,
  type SellerProofBindings,
} from './proof-storage';

export class ProofConflict extends Error {}

/** For authenticated setup pages. Never accesses a seller file or writes a new check. */
export async function proofRecoveryReadiness(
  db: D1Database,
  bindings: SellerProofBindings,
) {
  const setup = proofRecoverySetup(bindings);
  const unavailable = { ...setup, lastPassedAt: null, verified: false };
  try {
    const pair = await db
      .prepare(`SELECT id,action,request_id AS requestId,actor_id AS actor,created_at AS at,next_json AS payload,command_result_json AS receipt
      FROM audit_logs WHERE subject_type='seller_document' AND subject_id='recovery-drill'
      AND action IN ('proof.checked.saved','proof.checked') ORDER BY created_at DESC,id DESC LIMIT 2`)
      .all<{
        id: string;
        action: string;
        requestId: string;
        actor: string;
        at: number;
        payload: string;
        receipt: string;
      }>();
    const saved = pair.results.find(
      (row) => row.action === 'proof.checked.saved',
    );
    const receipt = pair.results.find((row) => row.action === 'proof.checked');
    if (
      !saved ||
      !receipt ||
      saved.requestId !== receipt.requestId ||
      saved.at !== receipt.at ||
      saved.actor !== receipt.actor ||
      !proofUuid(saved.id) ||
      JSON.parse(receipt.receipt)?.id !== saved.id
    )
      return unavailable;
    const payload = JSON.parse(saved.payload);
    if (!Number.isSafeInteger(payload?.count) || payload.count < 1)
      return unavailable;
    return {
      ...setup,
      lastPassedAt: Number(saved.at),
      verified:
        setup.ready &&
        payload.count === setup.retained + 1 &&
        (await recoverySamplesMatch(bindings, payload.challenges)),
    };
  } catch {
    return unavailable;
  }
}
const stale = () =>
  new ProofConflict(
    'The request changed or ran out of time. Refresh and check the latest request.',
  );
const staff = (db: D1Database, id: string) =>
  staffMutationGuard(
    db,
    id,
    'business_settings.manage',
    ProofConflict,
    'super_admin',
  );
const lifetime = 30 * 60 * 1000;
const modes = ['protect', 'recoverOriginal', 'recoverPrevious'] as const;
type Mode = (typeof modes)[number];
const mode = (value: unknown): value is Mode => modes.some((m) => m === value);
type Proposal = {
  mode: Mode;
  active: string | null;
  digest: string;
  challenges: string[];
  revision: string;
};
type Entry = {
  id: string;
  actor: string | null;
  action: string;
  at: number;
  payload: string;
  requestId: string;
};
type Document = {
  id: string;
  seller: string;
  original: string;
  mime: string;
  size: number;
  at: number;
};
const projection =
  'd.id,d.seller_id AS seller,d.object_key AS original,d.mime_type AS mime,d.size_bytes AS size,d.uploaded_at AS at';
const decisions =
  "subject_type='seller_document' AND action IN ('proof.prepared.saved','proof.cancelled.saved','proof.activated.saved')";
const events = `${decisions} AND subject_id=?
  ORDER BY created_at DESC,id DESC LIMIT 1`;
async function latest(db: D1Database, id: string) {
  const { results } = await db
    .prepare(
      `SELECT id,actor_id AS actor,action,created_at AS at,next_json AS payload,request_id AS requestId
       FROM audit_logs WHERE ${decisions} AND subject_id=? ORDER BY created_at DESC,id DESC LIMIT 2`,
    )
    .bind(id)
    .all<Entry>();
  return results[0]
    ? { ...results[0], predecessor: results[1]?.id ?? null }
    : null;
}
const proposalPair = `SELECT id,command_result_json AS receipt,command_key AS commandKey,command_digest AS digest
  FROM audit_logs WHERE subject_type='seller_document' AND action='proof.prepared'
  AND subject_id=? AND HEX(subject_id)=HEX(?) AND HEX(actor_id)=HEX(?) AND HEX(request_id)=HEX(?) AND created_at=?`;
async function proposalReceipt(
  db: D1Database,
  id: string,
  last: Entry & { predecessor: string | null },
  pending: Proposal,
) {
  if (
    !last.actor ||
    !proofUuid(last.requestId) ||
    !Number.isSafeInteger(last.at) ||
    last.at > Date.now() ||
    last.at + lifetime <= Date.now() ||
    last.id !== (await successor(id, last.predecessor))
  )
    return null;
  const values = [id, id, last.actor, last.requestId, last.at];
  const row = await db
    .prepare(proposalPair)
    .bind(...values)
    .first<{
      id: string;
      receipt: string;
      commandKey: string;
      digest: string;
    }>();
  if (!row || JSON.parse(row.receipt)?.id !== last.id) return null;
  // Reuse the original command contract. This binds the requester, document,
  // source choice and control revision even when one person does both steps.
  const original = await commandReceipt(
    db,
    {
      actorId: last.actor,
      requestId: last.requestId,
      expectedRevision: last.predecessor,
      now: last.at,
    },
    { action: 'proof.prepared', subjectType: 'seller_document', subjectId: id },
    { action: pending.mode, controlRevision: pending.revision },
  );
  if (
    !original.replayed ||
    (original.result as { id?: unknown })?.id !== last.id
  )
    return null;
  return () =>
    offerGuard(
      db,
      `EXISTS(${proposalPair} AND id=? AND HEX(command_result_json)=HEX(?) AND HEX(command_key)=HEX(?) AND HEX(command_digest)=HEX(?))`,
      [...values, row.id, row.receipt, row.commandKey, row.digest],
    );
}
function request(row: Entry | null) {
  if (row?.action !== 'proof.prepared.saved') return null;
  const p: Proposal = JSON.parse(row.payload);
  if (
    !mode(p.mode) ||
    !Array.isArray(p.challenges) ||
    !proofUuid(row.id) ||
    !/^[a-f0-9]{64}$/.test(p.digest)
  )
    throw stale();
  return p;
}
const valid = (d: Document) =>
  /^[A-Za-z0-9_-]{1,160}$/.test(d.id) &&
  /^[A-Za-z0-9_-]+$/.test(d.seller) &&
  d.original === 'private/seller-documents/' + d.seller + '/' + d.id &&
  (!/-hbproof\d+$/.test(d.id) || d.id.endsWith('-hbproof1')) &&
  d.size > 0 &&
  d.size <= maximumDocumentBytes &&
  ['application/pdf', 'image/jpeg', 'image/png'].includes(d.mime);

// Classify the same two most recent activation entries used by activeProof.
// Keep paths, document numbers, approval details and samples inside the query.
// A partial restore is neither a protected file nor an older file in use.
function recordQuery(db: D1Database) {
  const maria = (db as D1Database & { dialect?: string }).dialect === 'mariadb';
  const json = (column: string) =>
    `CASE WHEN json_valid(${column}) THEN ${column} END`;
  const field = (column: string, key: string) =>
    `${maria ? 'JSON_VALUE' : 'json_extract'}(${json(column)},'$.${key}')`;
  const kind = (column: string, key: string, type: 'array' | 'null') =>
    maria
      ? `JSON_TYPE(json_extract(${json(column)},'$.${key}'))='${type.toUpperCase()}'`
      : `json_type(${json(column)},'$.${key}')='${type}'`;
  const clean = (column: string, range: string) =>
    maria
      ? `BINARY ${column} NOT REGEXP '[^${range}]'`
      : `${column} NOT GLOB '*[^${range}]*'`;
  const uuid = (column: string) =>
    `(LENGTH(${column})=36 AND ${column} LIKE '________-____-____-____-____________'
      AND LENGTH(REPLACE(${column},'-',''))=32 AND ${clean(`REPLACE(${column},'-','')`, '0-9a-f')})`;
  const original = maria
    ? "CONCAT('private/seller-documents/',d.seller_id,'/',d.id)"
    : "'private/seller-documents/'||d.seller_id||'/'||d.id";
  const protectedOriginal = "HEX(SUBSTR(d.object_key,-9))=HEX('-hbproof1')";
  const unknownVersion = maria
    ? "BINARY d.id REGEXP '-hbproof[0-9]+$'"
    : "(d.id GLOB '*-hbproof[0-9]*' AND SUBSTR(d.id,INSTR(d.id,'-hbproof')+8) NOT GLOB '*[^0-9]*')";
  return `WITH changes AS (
    SELECT subject_id,action,actor_id,request_id,created_at,id,next_json,command_result_json,
      ROW_NUMBER() OVER (PARTITION BY subject_id ORDER BY created_at DESC,id DESC) AS pos
    FROM audit_logs WHERE subject_type='seller_document' AND action IN ('proof.activated.saved','proof.activated')
  ), paired AS (
    SELECT a.subject_id FROM changes a JOIN changes c ON c.subject_id=a.subject_id
      AND a.pos<=2 AND c.pos<=2 AND a.action='proof.activated.saved' AND c.action='proof.activated'
      AND a.created_at=c.created_at AND HEX(a.actor_id)=HEX(c.actor_id)
      AND HEX(a.request_id)=HEX(c.request_id) AND HEX(${field('c.command_result_json', 'id')})=HEX(a.id)
    WHERE ${uuid('a.id')} AND ${uuid('a.request_id')} AND ${uuid(field('a.next_json', 'copy'))}
      AND ${uuid(field('a.next_json', 'proposal'))} AND (${kind('a.next_json', 'previous', 'null')} OR ${uuid(field('a.next_json', 'previous'))})
      AND LENGTH(${field('a.next_json', 'digest')})=64 AND ${clean(field('a.next_json', 'digest'), '0-9a-f')}
  ), decisions AS (
    SELECT subject_id,action,id,next_json,
      ROW_NUMBER() OVER (PARTITION BY subject_id ORDER BY created_at DESC,id DESC) AS pos
    FROM audit_logs WHERE ${decisions}
  ), records AS (
    SELECT d.id,
      CASE WHEN ${protectedOriginal} THEN 0 ELSE 1 END AS plain,
      CASE WHEN s.action='proof.prepared.saved' THEN 1 ELSE 0 END AS pending,
      CASE WHEN LENGTH(d.id) BETWEEN 1 AND 160 AND LENGTH(d.seller_id)>0
        AND ${clean('d.id', 'A-Za-z0-9_-')} AND ${clean('d.seller_id', 'A-Za-z0-9_-')}
        AND HEX(d.object_key)=HEX(${original})
        AND (NOT (${unknownVersion}) OR ${protectedOriginal})
        AND d.size_bytes BETWEEN 1 AND ${maximumDocumentBytes} AND d.mime_type IN ('application/pdf','image/jpeg','image/png')
        AND (a.subject_id IS NULL OR p.subject_id IS NOT NULL)
        AND (s.action IS NULL OR s.action<>'proof.prepared.saved' OR (
          ${uuid('s.id')} AND ${field('s.next_json', 'mode')} IN ('protect','recoverOriginal','recoverPrevious')
          AND LENGTH(${field('s.next_json', 'digest')})=64 AND ${clean(field('s.next_json', 'digest'), '0-9a-f')}
          AND ${kind('s.next_json', 'challenges', 'array')}))
        THEN CASE WHEN p.subject_id IS NOT NULL OR ${protectedOriginal}
          THEN 'protected' ELSE 'older' END
        ELSE 'review' END AS category
    FROM seller_documents d LEFT JOIN changes a ON a.subject_id=d.id AND a.pos=1
    LEFT JOIN paired p ON p.subject_id=d.id LEFT JOIN decisions s ON s.subject_id=d.id AND s.pos=1
  )`;
}
export async function proofRecordSummary(db: D1Database) {
  const row = await db
    .prepare(`${recordQuery(db)}
    SELECT COUNT(*) AS total,COUNT(CASE WHEN category='older' THEN 1 END) AS older,
      COUNT(CASE WHEN category='protected' THEN 1 END) AS protectedCount,
      COUNT(CASE WHEN category='review' THEN 1 END) AS review,
      COUNT(CASE WHEN plain=1 THEN 1 END) AS retainedPlain,
      COUNT(CASE WHEN pending=1 AND category<>'review' THEN 1 END) AS pending FROM records`)
    .first<{
      total: number;
      older: number;
      protectedCount: number;
      review: number;
      retainedPlain: number;
      pending: number;
    }>();
  if (!row) throw stale();
  return {
    total: Number(row.total),
    older: Number(row.older),
    protected: Number(row.protectedCount),
    review: Number(row.review),
    retainedPlain: Number(row.retainedPlain),
    pending: Number(row.pending),
  };
}
const historyLabels = {
  'proof.checked.saved': 'Recovery check passed',
  'proof.prepared.saved': 'A copy was requested',
  'proof.activated.saved': 'A verified copy is in use',
  'proof.cancelled.saved': 'Request cancelled',
  'proof.interrupted': 'Check stopped. Review the file in use.',
  'proof.copy_started': 'Copy started',
} as const;
export async function proofInventory(
  db: D1Database,
  bindings: SellerProofBindings,
  actor: string,
  page = 1,
) {
  const authority = await staff(db, actor);
  const control = await readControl(db, 'proofMaintenance');
  const setup = await proofRecoveryReadiness(db, bindings);
  const counts = await proofRecordSummary(db);
  const pages = Math.max(1, Math.ceil(counts.total / 12));
  page = Number.isSafeInteger(page) ? Math.min(Math.max(1, page), pages) : 1;
  const docs = await db
    .prepare(`${recordQuery(db)}
      SELECT ${projection},r.category FROM seller_documents d JOIN records r ON d.id=r.id
      ORDER BY CASE WHEN r.category='review' THEN 1 WHEN r.pending=1 THEN 0 ELSE 2 END,
        d.uploaded_at,d.id LIMIT 12 OFFSET ?`)
    .bind((page - 1) * 12)
    .all<Document & { category: string }>();
  const rows = await Promise.all(
    docs.results.map(async (d) => {
      const current = await activeProof(db, d.id)
        .then((active) => ({ active, ok: true }))
        .catch(() => ({ active: null, ok: false }));
      const active = current.active;
      const last = await latest(db, d.id);
      let pending: Proposal | null = null;
      let intact = current.ok && valid(d) && d.category !== 'review';
      try {
        pending = request(last);
      } catch {
        intact = false;
      }
      const canReview = !!(
        pending &&
        last?.actor &&
        pending.active === (active?.id ?? null) &&
        (await staff(db, last.actor)
          .then(() => true)
          .catch(() => false)) &&
        (await proposalReceipt(db, d.id, last, pending).catch(() => null))
      );
      return {
        id: d.id,
        at: d.at,
        valid: intact,
        protected: intact && (!!active || d.original.endsWith('-hbproof1')),
        original: !!active,
        previous: !!active?.previous,
        proposal: last?.id ?? null,
        pending:
          intact && pending && last
            ? {
                mode: pending.mode,
                own: last.actor === actor,
                until: last.at + lifetime,
                stale:
                  !canReview ||
                  pending.revision !== control.setting.revision ||
                  (setup.ready &&
                    !(await recoverySamplesMatch(
                      bindings,
                      pending.challenges,
                    ))),
              }
            : null,
      };
    }),
  );
  const history = await db
    .prepare(`SELECT action, subject_id AS subject, created_at AS at, actor_id AS actor FROM audit_logs WHERE subject_type='seller_document'
    AND action IN (?,?,?,?,?,?) ORDER BY created_at DESC,id DESC LIMIT 10`)
    .bind(...Object.keys(historyLabels))
    .all<{
      action: keyof typeof historyLabels;
      subject: string;
      at: number;
      actor: string | null;
    }>();
  // Inventory has no files or personal details. Recheck authority and record
  // access without storing names, paths, document identifiers or key labels.
  await db.batch([
    ...authority.statements,
    db
      .prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,created_at)
    VALUES(?,?,'proof.inventory_viewed','seller_document','inventory',?)`)
      .bind(crypto.randomUUID(), actor, Date.now()),
  ]);
  return {
    page,
    pages,
    ...counts,
    enabled: control.enabled,
    revision: control.setting.revision,
    configured: setup.ready,
    setup,
    rows,
    history: history.results.map((r) => ({
      title: historyLabels[r.action],
      document:
        r.subject === 'recovery-drill' ||
        !/^[A-Za-z0-9_-]{1,160}$/.test(r.subject)
          ? null
          : r.subject.replace(/-hbproof1$/, '').slice(-12),
      at: r.at,
      own: r.actor === actor,
    })),
  };
}
export type ProofInventory = Awaited<ReturnType<typeof proofInventory>>;

// A successful key drill covers only the entries supplied to it. Both rings
// could have lost the same older entry. Check the protected original and all
// earlier approved copies for this document before creating another one.
// An unreadable selected copy may be replaced only by explicit recovery.
async function checkRetained(
  db: D1Database,
  bindings: SellerProofBindings,
  bucket: R2Bucket,
  document: Document,
  selected: string,
  source: Mode,
) {
  const copies = await db
    .prepare(`SELECT next_json AS payload FROM audit_logs
     WHERE subject_type='seller_document' AND subject_id=? AND action='proof.activated.saved'`)
    .bind(document.id)
    .all<{ payload: string }>();
  const references = copies.results.map((row) =>
    copyKey(document.original, JSON.parse(row.payload).copy),
  );
  if (document.original.endsWith('-hbproof1'))
    references.push(document.original);
  for (const key of references) {
    const marker = await bucket.head(key);
    const status = proofKeyUse(bindings, marker?.customMetadata?.hbproofkey);
    if (status === 'missing')
      throw new ProofConflict(
        'An older key is missing. Ask the server owner to restore every earlier key before copying.',
      );
    if (
      (source === 'protect' || key === selected) &&
      (!marker || status === 'unknown')
    )
      throw new ProofConflict(
        'A retained file needs a storage review. Ask the server owner to check the backup.',
      );
  }
}

// Derive the saved event ID from the previous event, independently of the
// reviewer and their choice. A competing cancel or approval can never claim
// the same predecessor twice, even on a read-committed database.
async function successor(documentId: string, predecessor: string | null) {
  const raw = new TextEncoder().encode(
    JSON.stringify(['proof-successor-v1', documentId, predecessor]),
  );
  const hex = Buffer.from(await crypto.subtle.digest('SHA-256', raw)).toString(
    'hex',
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '8' + hex.slice(13, 16),
    '8' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

export async function saveProofMaintenance(
  db: D1Database,
  bindings: SellerProofBindings,
  actor: string,
  data: Record<string, unknown>,
  liveGuards: () => D1PreparedStatement[],
) {
  const current = await staff(db, actor);
  const {
    action,
    documentId,
    requestId,
    proposal,
    confirmed,
    controlRevision,
  } = data;
  if (
    Object.keys(data).some(
      (k) =>
        ![
          'action',
          'documentId',
          'requestId',
          'proposal',
          'confirmed',
          'controlRevision',
        ].includes(k),
    ) ||
    !(
      action === 'check' ||
      action === 'approve' ||
      action === 'cancel' ||
      mode(action)
    ) ||
    !proofUuid(requestId) ||
    confirmed !== true ||
    typeof controlRevision !== 'string' ||
    !controlRevision ||
    controlRevision.length > 191 ||
    !(proposal === null || proofUuid(proposal)) ||
    typeof documentId !== 'string' ||
    (action === 'check'
      ? documentId !== '' || proposal !== null
      : !/^[A-Za-z0-9_-]{1,160}$/.test(documentId))
  )
    throw stale();
  const id = action === 'check' ? 'recovery-drill' : documentId;
  const operation =
    action === 'check'
      ? 'proof.checked'
      : action === 'approve'
        ? 'proof.activated'
        : action === 'cancel'
          ? 'proof.cancelled'
          : 'proof.prepared';
  const context = {
    actorId: actor,
    requestId,
    expectedRevision: proposal,
    now: Date.now(),
  };
  const receipt = await commandReceipt(
    db,
    context,
    { action: operation, subjectType: 'seller_document', subjectId: id },
    { action, controlRevision },
    await nativeCommandProvenance(db, operation, proposal),
  ).catch((error: unknown) => {
    if (
      error instanceof Error &&
      error.message.includes('different command content')
    )
      throw stale();
    throw error;
  });
  if (receipt.replayed) return;
  const control = await readControl(db, 'proofMaintenance');
  if (
    (!control.enabled && action !== 'cancel') ||
    control.setting.revision !== controlRevision
  )
    throw stale();
  const event = (name: string, eventId: string, value: unknown = null) =>
    db
      .prepare(`INSERT INTO audit_logs
    (id,actor_id,action,subject_type,subject_id,request_id,next_json,created_at) VALUES(?,?,?,'seller_document',?,?,?,?)`)
      .bind(
        eventId,
        actor,
        name,
        id,
        requestId,
        JSON.stringify(value),
        context.now,
      );
  const steps: (() => D1PreparedStatement[])[] = [
    () => current.statements,
    liveGuards,
    control.guards,
  ];
  const guards = () => steps.flatMap((step) => step());
  const save = async (value: unknown) => {
    const eventId =
      action === 'check' ? crypto.randomUUID() : await successor(id, proposal);
    await db.batch([
      ...guards(),
      event(operation + '.saved', eventId, value),
      receipt.insert({ id: eventId }),
    ]);
  };
  let started = false;
  try {
    if (action !== 'cancel' && !proofRecoverySetup(bindings).ready)
      throw new ProofConflict(
        'Check the private storage and both sets of keys first.',
      );
    if (action === 'check') {
      await db.batch([
        ...guards(),
        event('proof.check_started', crypto.randomUUID()),
      ]);
      started = true;
      const checks = await verifyProofRecovery(bindings);
      if (!(await recoverySamplesMatch(bindings, checks))) throw stale();
      await save({ count: checks.length, challenges: checks });
      return;
    }
    const [document, selection, last] = await Promise.all([
      db
        .prepare(
          'SELECT ' + projection + ' FROM seller_documents d WHERE d.id=?',
        )
        .bind(id)
        .first<Document>(),
      readProofSelection(db, id),
      latest(db, id),
    ]);
    const { active } = selection;
    if (
      !document ||
      document.id !== id ||
      !valid(document) ||
      (last?.id ?? null) !== proposal
    )
      throw stale();
    const pending = request(last);
    if (mode(action) ? !!pending : !pending) throw stale();
    context.now = Math.max(Date.now(), (last?.at ?? 0) + 1);
    const { original, mime, size, seller } = document;
    steps.push(() =>
      offerGuard(
        db,
        `EXISTS(SELECT 1 FROM seller_documents WHERE id=? AND HEX(seller_id)=HEX(?) AND
      HEX(object_key)=HEX(?) AND HEX(mime_type)=HEX(?) AND size_bytes=?) AND COALESCE((SELECT id FROM audit_logs WHERE ${events}),'')=?`,
        [id, seller, original, mime, size, id, proposal ?? ''],
      ),
    );
    if (last) {
      steps.push(() =>
        offerGuard(
          db,
          `EXISTS(SELECT 1 FROM audit_logs WHERE id=? AND action=? AND created_at=? AND HEX(request_id)=HEX(?)
          AND HEX(next_json)=HEX(?) AND HEX(COALESCE(actor_id,''))=HEX(?))`,
          [
            last.id,
            last.action,
            last.at,
            last.requestId,
            last.payload,
            last.actor ?? '',
          ],
        ),
      );
    }
    if (action === 'cancel') {
      await save({ proposal });
      return;
    }
    steps.push(() =>
      offerGuard(db, selection.guard.sql, selection.guard.values),
    );
    if (action === 'approve') {
      if (
        !pending ||
        !last?.actor ||
        last.requestId === requestId ||
        pending.revision !== controlRevision ||
        pending.active !== (active?.id ?? null)
      )
        throw stale();
      // The route reauthenticates each action. Check the requester's current
      // permission too if someone else submitted the request.
      if (last.actor !== actor) {
        const requester = await staff(db, last.actor);
        steps.push(() => requester.statements);
      }
      const paired = await proposalReceipt(db, id, last, pending);
      if (!paired) throw stale();
      steps.push(paired, () =>
        offerGuard(db, `${checkoutCommitClock(db)} BETWEEN ? AND ?`, [
          last.at,
          last.at + lifetime - 1,
        ]),
      );
    }
    const source = mode(action) ? action : pending!.mode;
    if (
      (source !== 'protect' && !active) ||
      (source === 'recoverPrevious' && !active?.previous)
    )
      throw stale();
    await db.batch([
      ...guards(),
      event('proof.inspect_started', crypto.randomUUID(), { source, proposal }),
    ]);
    started = true;
    const challenges = await verifyProofRecovery(bindings, pending?.challenges);
    const bucket = bindings.MEDIA;
    if (!bucket) throw stale();
    const chosen =
      source === 'recoverPrevious'
        ? active?.previous
        : source === 'recoverOriginal'
          ? null
          : active?.copy;
    const selected = chosen ? copyKey(original, chosen) : original;
    await checkRetained(db, bindings, bucket, document, selected, source);
    const readSource = async () =>
      checkedProof(
        await getSellerProof(bindings, bucket, selected, mime),
        original,
        mime,
      );
    const file = await readSource();
    if (
      file.bytes.byteLength !== size ||
      (active && active.digest !== file.digest) ||
      (pending && pending.digest !== file.digest)
    )
      throw stale();
    if (!pending) {
      if (!(await recoverySamplesMatch(bindings, challenges))) throw stale();
      await save({
        mode: source,
        active: active?.id ?? null,
        digest: file.digest,
        challenges,
        revision: controlRevision,
      } satisfies Proposal);
      return;
    }
    // Reserve a unique object name in the audit trail first. Storage and D1
    // cannot commit together. A rejected candidate remains private and unselected.
    const copy = crypto.randomUUID();
    await db.batch([
      ...guards(),
      event('proof.copy_started', copy, { proposal }),
    ]);
    await writeCheckedProofCopy(bindings, bucket, original, mime, copy, file);
    // An external source can change during a long copy. Re-read it before
    // changing the selector. The retained reference is never overwritten.
    if ((await readSource()).digest !== pending.digest) throw stale();
    await verifyProofRecovery(bindings, pending.challenges);
    await save({
      copy,
      previous: active?.copy ?? null,
      digest: file.digest,
      proposal: proposal!,
    } satisfies Activation);
  } catch (error) {
    if (started)
      await event('proof.interrupted', crypto.randomUUID())
        .run()
        .catch(() => undefined);
    if (error instanceof ProofConflict) throw error;
    throw new ProofConflict(
      'Check the request, file and restored keys. Refresh before trying again.',
    );
  }
}
