import { Buffer } from 'node:buffer';
import { resolveRuntimeEnvironment } from '../staging/environment';
import { maximumDocumentBytes } from './application';
import { proofKeyRingsMatch, readProofKeyRing } from './proof-keys.mjs';

export interface SellerProofBindings {
  MEDIA?: R2Bucket;
  HASTABAZAAR_RUNTIME_ENV?: string;
  HATSKALA_STAGING_NATIVE?: string;
  APP_ORIGIN?: string;
  NODE_ENV?: string;
  HASTABAZAAR_PRIVATE_MEDIA_KEYS?: string;
  HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS?: string;
  HASTABAZAAR_SECURITY_KEY?: string;
}

// The database reference, independent of the blob and its metadata, declares
// the format. A missing key, sidecar or tag must never select a plaintext read.
const suffix = '-hbproof1';
const maximumMetadataBytes = 16 * 1024;
const ivBytes = 12;
const tagBytes = 16;
const maximumStoredBytes = ivBytes + tagBytes + 4 + maximumMetadataBytes + maximumDocumentBytes;
const encoder = new TextEncoder();
const unavailable = () => new Error('Private document storage is unavailable.');

// Encode the original UUID or digest without dropping bits. Even with the
// format suffix the draft ID fits VARCHAR(36), and the transition prefix stays
// intact for existing policy checks. Existing IDs are never rewritten.
function protectedId(id: string) {
  if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id))
    return Buffer.from(id.replaceAll('-', ''), 'hex').toString('base64url') + suffix;
  const digest = /^(bank-|identity-|replacement-|transition-)([\da-f]{48}|[\da-f]{64})$/.exec(id);
  if (!digest) throw unavailable();
  return digest[1] + Buffer.from(digest[2], 'hex').toString('base64url') + suffix;
}

// Keep the old format only for local development and isolated fixtures.
// A missing binding must not switch a hosted upload to plain storage.
function allowsLegacyWrite(bindings: SellerProofBindings) {
  if (bindings.HASTABAZAAR_PRIVATE_MEDIA_KEYS !== undefined || bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS !== undefined || bindings.NODE_ENV === 'production' ||
    bindings.HATSKALA_STAGING_NATIVE === '1') return false;
  try {
    return resolveRuntimeEnvironment({
      runtimeEnvironment: bindings.HASTABAZAAR_RUNTIME_ENV, appOrigin: bindings.APP_ORIGIN, nodeEnvironment: bindings.NODE_ENV,
    }).simulationAllowed;
  } catch {
    return false;
  }
}

export function proofWriteStatus(bindings: SellerProofBindings): 'encrypted' | 'local' | 'blocked' {
  if (allowsLegacyWrite(bindings)) return 'local';
  try { keyRing(bindings); return 'encrypted'; } catch { return 'blocked'; }
}

export function sellerProofId(bindings: SellerProofBindings, id: string): string {
  if (allowsLegacyWrite(bindings)) return id;
  keyRing(bindings);
  return protectedId(id);
}

/** Content-addressed corrections can be retried across the rollout. Keep
 * the original reference for the existing command receipt in either format. */
export async function sellerProofSubmission(db: D1Database, bindings: SellerProofBindings, sellerId: string, id: string) {
  const previous = await db.prepare('SELECT id FROM seller_documents WHERE seller_id=? AND id IN (?,?)')
    .bind(sellerId, id, protectedId(id)).first<{id: string}>();
  return {id: previous?.id ?? sellerProofId(bindings, id), saved: Boolean(previous)};
}

// Set the active label to a fresh key for new writes. Keep all older keys,
// including those needed for retained backups, under their original labels.
function keyRing(bindings: SellerProofBindings) {
  return readProofKeyRing(bindings.HASTABAZAAR_PRIVATE_MEDIA_KEYS, bindings.HASTABAZAAR_SECURITY_KEY);
}

function importKey(value: string, usage: 'encrypt' | 'decrypt') {
  return crypto.subtle.importKey('raw', Buffer.from(value, 'base64url'), 'AES-GCM', false, [usage]);
}

function algorithm(key: string, id: string, mime: string, iv: Uint8Array<ArrayBuffer>) {
  return {name: 'AES-GCM', iv, tagLength: tagBytes * 8,
    additionalData: encoder.encode(JSON.stringify(['seller-proof-v1', key, id, mime]))};
}

/** Only bounded originals enter this path. Public images, range reads and
 * raw media inventories keep their original storage semantics. */
export async function putSellerProof(
  bindings: SellerProofBindings, bucket: R2Bucket, key: string, value: File | ArrayBuffer,
  options: {httpMetadata: {contentType: string}; customMetadata?: Record<string, string>},
  createOnly=false,
) {
  if (allowsLegacyWrite(bindings) && !key.endsWith(suffix)) {
    await bucket.put(key, value instanceof ArrayBuffer ? value : value.stream(), options);
    return;
  }
  if (!key.endsWith(suffix) || !( /^private\/seller-(documents|drafts)\/[^/]+\/[^/]+$/.test(key) || /^private\/seller-dispatch-evidence\/pack-[a-zA-Z0-9_-]{22}-hbproof1$/.test(key) ) ||
      key.length > (key.startsWith('private/seller-drafts/') ? 255 : 191)) throw unavailable();
  const ring = keyRing(bindings);
  const size = value instanceof ArrayBuffer ? value.byteLength : value.size;
  const metadata = encoder.encode(JSON.stringify(options.customMetadata ?? {}));
  if (!size || size > maximumDocumentBytes || metadata.length > maximumMetadataBytes) throw unavailable();

  // Encrypt submitted payout details and all other application metadata along
  // with the original. Only the non-secret key label is stored separately.
  const clear = new Uint8Array(4 + metadata.length + size);
  new DataView(clear.buffer).setUint32(0, metadata.length);
  clear.set(metadata, 4);
  clear.set(new Uint8Array(value instanceof ArrayBuffer ? value : await value.arrayBuffer()), 4 + metadata.length);
  const iv = crypto.getRandomValues(new Uint8Array(ivBytes));
  const encrypted = await crypto.subtle.encrypt(algorithm(key, ring.active, options.httpMetadata.contentType, iv),
    await importKey(ring.keys.get(ring.active)!, 'encrypt'), clear);
  const stored = new Uint8Array(ivBytes + encrypted.byteLength);
  stored.set(iv);
  stored.set(new Uint8Array(encrypted), ivBytes);
  const saved = await bucket.put(key, stored, {
    httpMetadata: {contentType: 'application/octet-stream'}, customMetadata: {hbproofkey: ring.active},
    ...(createOnly?{onlyIf:{etagDoesNotMatch:'*'}}:{}),
  });
  if(createOnly && !saved) throw unavailable();
}

export async function readProofBytes(object: R2ObjectBody, encrypted = false) {
  if (!Number.isSafeInteger(object.size) || object.size <= (encrypted ? ivBytes + tagBytes + 4 : 0) ||
      object.size > (encrypted ? maximumStoredBytes : maximumDocumentBytes)) throw unavailable();
  const bytes = new Uint8Array(object.size);
  const reader = object.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.length - offset) throw unavailable();
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally { reader.releaseLock(); }
  if (offset !== bytes.length) throw unavailable();
  return bytes;
}

/** Use after authorizing the database record. The entire bounded envelope
 * authenticates before any file bytes or payout details become available. */
export async function getSellerProof(bindings: SellerProofBindings, bucket: R2Bucket, key: string, mime: string) {
  const object = await bucket.get(key);
  if (!object) return null;
  try {
    if (object.key !== key) throw unavailable();
    if (!key.endsWith(suffix)) {
      if (object.customMetadata?.hbproofkey !== undefined || /-hbproof\d+$/.test(key)) throw unavailable();
      return object;
    }
    const label = object.customMetadata?.hbproofkey;
    const secret = label && keyRing(bindings).keys.get(label);
    if (!secret || !label) throw unavailable();
    const stored = await readProofBytes(object,true);
    const clear = await crypto.subtle.decrypt(algorithm(key, label, mime, stored.subarray(0, ivBytes)),
      await importKey(secret, 'decrypt'), stored.subarray(ivBytes));
    const length = new DataView(clear).getUint32(0);
    const size = clear.byteLength - 4 - length;
    if (length > maximumMetadataBytes || size < 1 || size > maximumDocumentBytes) throw unavailable();
    const customMetadata = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(
      new Uint8Array(clear, 4, length))) as Record<string, string>;
    return {body: new Uint8Array(clear, 4 + length), size, customMetadata, httpEtag: object.httpEtag};
  } catch {
    await object.body.cancel().catch(() => undefined);
    throw unavailable();
  }
}

// Only a separately restored server binding can pass this drill. No key,
// label, file content or password goes in the persisted test challenges.
function restored(bindings:SellerProofBindings): SellerProofBindings {
  return {HASTABAZAAR_PRIVATE_MEDIA_KEYS:bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS,
    HASTABAZAAR_SECURITY_KEY:bindings.HASTABAZAAR_SECURITY_KEY, NODE_ENV:'production'};
}

type RecoverySetup = {
  ready: boolean;
  issue: 'media' | 'current' | 'backup' | 'mismatch' | null;
  retained: number;
};

/** Inspect only the server configuration. No file access or key labels. */
export function proofRecoverySetup(
  bindings: SellerProofBindings,
): RecoverySetup {
  let retained = 0;
  let issue: RecoverySetup['issue'] = 'current';
  try {
    const live = keyRing(bindings);
    retained = live.keys.size - 1;
    issue = 'backup';
    const backup = keyRing(restored(bindings));
    issue = 'mismatch';
    if (!proofKeyRingsMatch(live, backup))
      return { ready: false, issue, retained };
    issue = 'media';
    const bucket = bindings.MEDIA;
    if (
      !bucket ||
      typeof bucket.head !== 'function' ||
      typeof bucket.get !== 'function' ||
      typeof bucket.put !== 'function'
    )
      return { ready: false, issue, retained };
    return { ready: true, issue: null, retained };
  } catch {
    return { ready: false, issue, retained };
  }
}

// A marker can tell staff that an older key is needed. It cannot prove
// integrity. Only an authenticated read of the chosen file can do that.
export function proofKeyUse(bindings: SellerProofBindings, label: unknown) {
  if (typeof label !== 'string' || !label) return 'unknown';
  const ring = keyRing(bindings);
  return label === ring.active
    ? 'current'
    : ring.keys.has(label)
      ? 'older'
      : 'missing';
}

/** Verify a saved sample without issuing another challenge or opening a file. */
export async function recoverySamplesMatch(
  bindings: SellerProofBindings,
  samples: unknown,
) {
  try {
    if (!Array.isArray(samples) || !proofRecoverySetup(bindings).ready)
      return false;
    const live = keyRing(bindings);
    if (samples.length !== live.keys.size) return false;
    for (const [index, label] of [...live.keys.keys()].sort().entries()) {
      const token = samples[index];
      if (typeof token !== 'string' || token.length > 128) return false;
      const data = new Uint8Array(Buffer.from(token, 'base64url'));
      if (Buffer.from(data).toString('base64url') !== token) return false;
      await checkRecoverySample(
        live.active,
        label,
        live.keys.get(label)!,
        data,
      );
    }
    return true;
  } catch {
    return false;
  }
}

const sample = encoder.encode('HB seller proof recovery drill v1');
const sampleParams = (
  active: string,
  label: string,
  iv: Uint8Array<ArrayBuffer>,
) => ({
  name: 'AES-GCM',
  iv,
  additionalData: encoder.encode(
    JSON.stringify(['proof-recovery-v1', active, label]),
  ),
});
async function checkRecoverySample(
  active: string,
  label: string,
  secret: string,
  data: Uint8Array<ArrayBuffer>,
) {
  const result = await crypto.subtle.decrypt(
    sampleParams(active, label, data.subarray(0, ivBytes)),
    await importKey(secret, 'decrypt'),
    data.subarray(ivBytes),
  );
  if (!Buffer.from(result).equals(sample)) throw unavailable();
}

export async function verifyProofRecovery(
  bindings: SellerProofBindings,
  previous?: string[],
) {
  const live = keyRing(bindings),
    backup = keyRing(restored(bindings));
  if (
    !proofKeyRingsMatch(live, backup) ||
    (previous !== undefined &&
      !(await recoverySamplesMatch(bindings, previous)))
  )
    throw unavailable();
  const challenges: string[] = [];
  for (const label of [...live.keys.keys()].sort()) {
    const saved = backup.keys.get(label);
    if (!saved) throw unavailable();
    const secret = live.keys.get(label)!;
    const iv = crypto.getRandomValues(new Uint8Array(ivBytes));
    const challenge = await crypto.subtle.encrypt(
      sampleParams(live.active, label, iv),
      await importKey(secret, 'encrypt'),
      sample,
    );
    const data = new Uint8Array(ivBytes + challenge.byteLength);
    data.set(iv);
    data.set(new Uint8Array(challenge), ivBytes);
    await checkRecoverySample(live.active, label, saved, data);
    challenges.push(Buffer.from(data).toString('base64url'));
  }
  return challenges;
}

export async function getRestoredProof(bindings:SellerProofBindings,bucket:R2Bucket,key:string,mime:string) {
  if(!key.endsWith(suffix)) throw unavailable();
  return getSellerProof(restored(bindings),bucket,key,mime);
}
