import './helpers/seller-registration-runtime';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { proofWriteStatus, getSellerProof, putSellerProof, sellerProofId, type SellerProofBindings } from '../lib/sellers/proof-storage';
import { sellerDocumentScopeFixture } from './helpers/seller-document-scope-fixture';
import { registrationScopeOrigin as origin } from './helpers/seller-registration-scope-fixture';
import { passivePdfFixture } from './helpers/passive-pdf';

const key = (id: string) => ({id, key: Buffer.from(randomBytes(32)).toString('base64url')});
const ring = (active: string, ...keys: ReturnType<typeof key>[]) =>
  ({HASTABAZAAR_PRIVATE_MEDIA_KEYS: JSON.stringify({active, keys})});
const mime = 'application/pdf';
const source = passivePdfFixture('Synthetic private proof');
const file = () => new File([source], 'sample.pdf', {type: mime});
const options = {httpMetadata: {contentType: mime}, customMetadata: {submittedPayout: 'fictional-bank-reference'}};
const local = {HASTABAZAAR_RUNTIME_ENV:'local_staging',APP_ORIGIN:'http://localhost:3018'};
const reference = (bindings: SellerProofBindings) => 'private/seller-documents/owner/' + sellerProofId(bindings, crypto.randomUUID());
async function storage() {
  const {LocalMediaBucket} = await import('../lib/runtime/node-bindings');
  const root = await mkdtemp(join(tmpdir(), 'hzb-synthetic-proofs-'));
  return {root, bucket: new LocalMediaBucket(root) as unknown as R2Bucket};
}

void test('protected UUID and digest references fit existing columns and preserve policy prefixes', () => {
  const bindings = ring('v1', key('v1'));
  const uuid = crypto.randomUUID();
  assert.equal(sellerProofId(local, uuid), uuid);
  const draft = sellerProofId(bindings, uuid);
  assert.match(draft, /^[a-zA-Z0-9_-]{1,36}$/);
  assert.ok(('private/seller-drafts/' + 'u'.repeat(191) + '/' + draft).length <= 255);
  for (const prefix of ['transition-', 'bank-', 'identity-', 'replacement-']) {
    const original = prefix + 'e'.repeat(prefix === 'transition-' ? 48 : 64);
    const id = sellerProofId(bindings, original);
    assert.ok(id.startsWith(prefix) && id.length <= original.length);
    assert.match(id, /^[a-zA-Z0-9_-]{1,160}$/);
    assert.ok(('private/seller-documents/' + uuid + '/' + id).length <= 191);
  }
});

void test('legacy and public files coexist with encrypted originals, private metadata and rotated keys', async () => {
  const {root, bucket} = await storage();
  const first = key('first'), next = key('next');
  const initial = ring(first.id, first), rotated = ring(next.id, next, first);
  const old = reference(local), one = reference(initial), two = reference(rotated);
  await putSellerProof(local, bucket, old, file(), options);
  await putSellerProof(initial, bucket, one, file(), options);
  await putSellerProof(rotated, bucket, two, await file().arrayBuffer(), options);
  assert.equal(await readFile(join(root, old), 'utf8'), source);
  for (const [id, label] of [[one, 'first'], [two, 'next']]) {
    const raw = await readFile(join(root, id), 'utf8');
    assert.ok(!raw.includes('Synthetic private proof') && !raw.includes('fictional-bank-reference'));
    const metadata = JSON.parse(await readFile(join(root, id + '.metadata.json'), 'utf8'));
    assert.deepEqual(metadata.customMetadata, {hbproofkey: label});
    assert.equal(metadata.httpMetadata.contentType, 'application/octet-stream');
  }
  for (const id of [old, one, two]) {
    const opened = await getSellerProof(rotated, bucket, id, mime);
    assert.equal(opened?.size, file().size);
    assert.deepEqual(opened?.customMetadata, options.customMetadata);
    assert.equal(await new Response(opened!.body).text(), source);
  }
  await assert.rejects(getSellerProof(initial, bucket, two, mime), /unavailable/);
  await assert.rejects(getSellerProof(ring(next.id, next), bucket, one, mime), /unavailable/);
  await bucket.put('public/picture', new Uint8Array([4, 5, 6]));
  const image = await bucket.get('public/picture', {range: {offset: 1, length: 1}});
  assert.deepEqual(new Uint8Array(await new Response(image!.body).arrayBuffer()), new Uint8Array([5]));
});

void test('missing keys, damaged metadata, altered bytes, mismatched names and sizes fail before exposure', async () => {
  const {root, bucket} = await storage();
  const first = key('first'), bindings = ring(first.id, first);
  const id = reference(bindings);
  await putSellerProof(bindings, bucket, id, file(), options);
  const original = await readFile(join(root, id));
  await putSellerProof(bindings, bucket, id, file(), options);
  assert.notDeepEqual(original, await readFile(join(root, id)));
  const storedOptions = {customMetadata: {hbproofkey: first.id}};
  const blocked = (config: SellerProofBindings = bindings, name = id, type = mime) =>
    assert.rejects(getSellerProof(config, bucket, name, type), /unavailable/);
  await blocked({});
  await blocked(ring('first', key('first')));
  await blocked(bindings, id, 'image/png');
  const other = reference(bindings);
  await bucket.put(other, original, storedOptions);
  await blocked(bindings, other);
  for (const index of [0, 16, original.length - 1]) {
    const damaged = new Uint8Array(original);
    damaged[index] ^= 1;
    await bucket.put(id, damaged, storedOptions);
    await blocked();
  }
  await bucket.put(id, original.subarray(0, -1), storedOptions);
  await blocked();
  await bucket.put(id, original, {customMetadata: {hbproofkey: 'renamed'}});
  await blocked(ring('renamed', {...first, id: 'renamed'}));
  await bucket.put(id, source);
  await blocked();
  await blocked({});
  await bucket.put(id, source, storedOptions);
  await blocked();
  const partial = (size: number) => ({async get() {
    return {key: id, size, ...storedOptions, body: new Response(original).body};
  }}) as unknown as R2Bucket;
  for (const size of [original.length - 1, original.length + 1, 100_000_000])
    await assert.rejects(getSellerProof(bindings, partial(size), id, mime), /unavailable/);
});

void test('invalid bindings, reused account keys and inconsistent references never write clear files', async () => {
  const {bucket} = await storage();
  const first = key('first'), valid = ring(first.id, first);
  const id = reference(valid);
  for (const bindings of [{}, {HASTABAZAAR_PRIVATE_MEDIA_KEYS: ''}, {HASTABAZAAR_PRIVATE_MEDIA_KEYS: '{'},
    ring('missing', first), ring('first', first, key('first')), ring('first', first, {...first, id: 'alias'}),
    ring('first', {id: 'first', key: 'short'}), {...valid, HASTABAZAAR_SECURITY_KEY: first.key}])
    await assert.rejects(putSellerProof(bindings, bucket, id, file(), options), /unavailable/);
  await assert.rejects(putSellerProof(valid, bucket, reference(local), file(), options), /unavailable/);
  await assert.rejects(putSellerProof(valid, bucket, id, new ArrayBuffer(5 * 1024 * 1024 + 1), options), /unavailable/);
  assert.equal((await bucket.list()).objects.length, 0);
});

void test('real correction, replay, owner download and staff review use the encrypted local original', async () => {
  const f = await sellerDocumentScopeFixture();
  try {
    const {bucket} = await storage();
    globalThis.registrationScopeBucket = bucket;
    const first = key('first');
    globalThis.registrationScopeMediaKeys = ring('first', first).HASTABAZAAR_PRIVATE_MEDIA_KEYS;
    const correction = await import('../app/api/seller-applications/documents/[id]/replacement/route');
    const seller = await import('../app/api/seller-applications/documents/[id]/route');
    const staff = await import('../app/api/admin/seller-documents/[id]/route');
    const body = f.correction();
    const bytes = await (body.get('document') as File).arrayBuffer();
    const save = () => correction.POST(new Request(origin + '/api/seller-applications/documents/' + f.document.id + '/replacement',
      {method: 'POST', headers: {origin, 'X-Hastabazaar-Actor': 'registration-b'}, body}),
      {params: Promise.resolve({id: f.document.id})});
    const saved = await save();
    assert.equal(saved.status, 200, await saved.clone().text());
    const {documentId: id} = await saved.json() as {documentId: string};
    const args = {params: Promise.resolve({id})};
    const ownerRead = () => seller.GET(new Request(origin + '/api/seller-applications/documents/' + id), args);
    const staffRead = () => staff.GET(new Request(origin + '/api/admin/seller-documents/' + id,
      {headers: {'X-Hastabazaar-Actor': 'reviewer'}}), args);
    const inventory = (await bucket.list()).objects;
    assert.equal(inventory.length, 1);
    assert.equal(inventory[0].customMetadata?.hbproofkey, 'first');
    globalThis.registrationScopeMediaKeys = ring('next', key('next'), first).HASTABAZAAR_PRIVATE_MEDIA_KEYS;
    assert.equal((await (await save()).json() as {documentId: string}).documentId, id);
    assert.equal((await bucket.head(inventory[0].key))?.etag, inventory[0].etag);
    const response = await ownerRead();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.arrayBuffer(), bytes);
    f.select('registration-a');
    assert.equal((await ownerRead()).status, 404);
    assert.equal((await staffRead()).status, 403);
    f.sqlite.exec("UPDATE users SET auth_subject='reviewer' WHERE id='reviewer'");
    globalThis.registrationScopeIdentity = {userId: 'reviewer', email: 'reviewer@local.hastabazaar.test'};
    const reviewed = await staffRead();
    assert.equal(reviewed.status, 200, await reviewed.clone().text());
    assert.match(reviewed.headers.get('cache-control')!, /private, no-store/);
    assert.deepEqual(await reviewed.arrayBuffer(), bytes);
    const events=()=>f.sqlite.prepare("SELECT actor_id,subject_id,reason FROM audit_logs WHERE action='seller_document.viewed'").all();
    assert.deepEqual(events().map(row=>({...row})),[{actor_id:'reviewer',subject_id:id,reason:'Opened original proof'}]);
    f.sqlite.exec("CREATE TRIGGER block_access_record BEFORE INSERT ON audit_logs WHEN NEW.action='seller_document.viewed' BEGIN SELECT RAISE(ABORT, 'Audit unavailable'); END");
    assert.equal((await staffRead()).status,500);
    assert.equal(events().length,1);
    f.sqlite.exec('DROP TRIGGER block_access_record');
    globalThis.registrationScopeMediaKeys = undefined;
    assert.equal((await staffRead()).status, 500);
    f.select('registration-b');
    assert.equal((await ownerRead()).status, 503);
    assert.equal((await (await save()).json() as {documentId: string}).documentId, id);
    assert.equal((await bucket.list()).objects.length, 1);
  } finally {
    globalThis.registrationScopeMediaKeys = undefined;
    globalThis.registrationScopeIdentity = null;
    f.dispose();
  }
});

void test('saved draft API protects the original and returns the original size only after authentication', async () => {
  const f = await sellerDocumentScopeFixture();
  try {
    const {bucket} = await storage();
    globalThis.registrationScopeBucket = bucket;
    globalThis.registrationScopeMediaKeys = ring('draft', key('draft')).HASTABAZAAR_PRIVATE_MEDIA_KEYS;
    const draft = await import('../app/api/seller-applications/draft/route');
    const path = origin + '/api/seller-applications/draft';
    const headers = {origin, 'X-Draft-Account': 'registration-b'};
    const body = new FormData();
    body.set('payload', JSON.stringify({revision: null, changeId: crypto.randomUUID(), attemptId: crypto.randomUUID(),
      formVersion: 1, answers: {}, files: {}}));
    body.set('representativeIdentity', file());
    const save = () => draft.PUT(new Request(path, {method: 'PUT', headers, body}));
    const response = await save();
    assert.equal(response.status, 200, await response.clone().text());
    const record = (await response.json() as {draft: {files: {representativeIdentity: {size: number; id: string}}}})
      .draft.files.representativeIdentity;
    assert.equal(record.size, file().size);
    assert.ok(record.id.length <= 36);
    assert.equal((await save()).status, 200);
    const objects = (await bucket.list()).objects;
    assert.equal(objects.length, 1);
    assert.equal(objects[0].key, 'private/seller-drafts/registration-b/' + record.id);
    assert.equal(objects[0].customMetadata?.hbproofkey, 'draft');
    const open = () => draft.GET(new Request(path + '?file=' + record.id, {headers}));
    const original = await open();
    assert.equal(original.status, 200, await original.clone().text());
    assert.equal(await original.text(), source);
    globalThis.registrationScopeMediaKeys = undefined;
    assert.equal((await open()).status, 503);
    f.select('registration-a');
    assert.equal((await open()).status, 403);
  } finally {
    globalThis.registrationScopeMediaKeys = undefined;
    globalThis.registrationScopeIdentity = null;
    f.dispose();
  }
});

void test('hosted writes need a separate valid key ring and old proof reads remain available',async()=>{
  const {bucket}=await storage();
  const old=reference(local);
  await putSellerProof(local,bucket,old,file(),options);
  const valid=ring('active',key('active'));
  assert.equal(proofWriteStatus(local),'local');
  for (const bindings of [{},{...local,APP_ORIGIN:'https://staging.example.test'},{NODE_ENV:'production'},{HASTABAZAAR_RUNTIME_ENV:'production'},{HASTABAZAAR_RUNTIME_ENV:'staging'},{HASTABAZAAR_RUNTIME_ENV:'local_staging',HATSKALA_STAGING_NATIVE:'1'}]) {
    assert.equal(proofWriteStatus(bindings),'blocked');
    assert.throws(()=>reference(bindings),/unavailable/);
    await assert.rejects(putSellerProof(bindings,bucket,old,file(),options),/unavailable/);
    assert.equal(proofWriteStatus({...bindings,...valid}),'encrypted');
    assert.equal((await getSellerProof(bindings,bucket,old,mime))?.size,file().size);
  }
});
