import './helpers/seller-registration-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { initialRule } from '../lib/control-centre/features';
import { getSellerApplicationForReview, getSellerDocumentForStaff } from '../lib/db/repositories/seller-applications';
import { sellerDocumentWorkspace } from '../lib/sellers/document-workspace';
import { verifySellerDocument } from '../lib/sellers/document-review';
import { readRegistration } from '../lib/sellers/registration-store';
import { sellerBankState, submitSellerBankDetails } from '../lib/sellers/bank-details';
import { getRegisteredSellerTerms } from '../lib/db/repositories/marketplace-settings';
import { passivePdfFixture } from './helpers/passive-pdf';
import { listReviewTasks } from '../lib/workflows/review-tasks';
import { sellerRegistrationScopeFixture, registrationAddressFixture, registrationScopeOrigin as origin } from './helpers/seller-registration-scope-fixture';

const user = 'registration-b';
const url = origin + '/api/seller-registrations';
const key = 'registrationWithdrawal';
const headers = { origin, 'X-Hastabazaar-Actor': user };
type Registration = {
  answers: Record<string, string[]>;
  version: number;
  removableFields: string[];
  removalPaused: boolean;
  documents: Record<string, { name: string }>;
};

function update(saved: Registration) {
  const form = new FormData();
  for (const [name, values] of Object.entries(saved.answers)) {
    if (name === 'registrationEmail' || name.startsWith('custom.')) continue;
    for (const value of values) form.append(name, value);
  }
  form.set('email', user + '@local.hastabazaar.test');
  form.set('revision', String(saved.version));
  form.set('formVersion', '1');
  form.set('requestId', crypto.randomUUID());
  form.set('withdrawDocument', saved.version + ':representativeIdentity');
  return form;
}

async function setup() {
  const f = await sellerRegistrationScopeFixture();
  f.select(user);
  const read = async () => {
    const response = await f.api.GET(new Request(url, { headers }));
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json() as { registration: Registration }).registration;
  };
  const put = (body: FormData) => f.api.PUT(new Request(url, { method: 'PUT', headers, body }));
  const document = await f.db.prepare(`SELECT d.id, d.seller_id AS sellerId FROM seller_documents d
    JOIN seller_profiles s ON s.id=d.seller_id WHERE s.user_id=?`).bind(user).first<{id: string; sellerId: string}>();
  assert.ok(document);
  const { id, sellerId } = document;
  const change = async (mode: 'on' | 'off', starts: number | null = null) => {
    const { setting } = await readControl(f.db, key);
    return saveControl(f.db, 'reviewer', {
      key, revision: setting.revision, currentStart: null, starts,
      reason: 'Test the registration document setting', rule: { ...initialRule(key), mode },
    });
  };
  return { ...f, read, put, id, sellerId, change };
}

void test('only the owner can explicitly withdraw an unverified registration file, once', async () => {
  const f = await setup();
  try {
    const before = await f.read();
    const other = await readRegistration(f.db, 'registration-a');
    const storage = new Map(f.objects);
    const { GET } = await import('../app/api/seller-applications/documents/[id]/route');
    const open = () => GET(new Request(origin + '/api/seller-applications/documents/' + f.id),
      { params: Promise.resolve({id: f.id}) });
    assert.deepEqual(before.removableFields, ['representativeIdentity']);
    assert.equal((await open()).status, 200);
    assert.ok(await getSellerDocumentForStaff(f.db, f.id, 'reviewer'));
    const form = update(before);
    f.select('registration-a');
    assert.equal((await f.put(form)).status, 403);
    f.select(user);
    for (const value of ['1:unknown', '1:representativeIdentity', '0:representativeIdentity']) {
      const invalid = update(before);
      invalid.append('withdrawDocument', value);
      assert.equal((await f.put(invalid)).status, 400);
    }
    const both = update(before);
    both.append('representativeIdentity', new File(['test'], 'other.pdf'));
    assert.equal((await f.put(both)).status, 400);
    assert.deepEqual(await f.read(), before);

    const response = await f.put(form);
    assert.equal(response.status, 200, await response.text());
    assert.equal((await f.put(form)).status, 200);
    assert.equal((await f.put(update(before))).status, 409);
    const after = await f.read();
    assert.equal(after.version, before.version + 1);
    assert.deepEqual(after.documents, {});
    assert.equal(after.answers.withdrawDocument, undefined);
    assert.equal((await open()).status, 404);
    assert.equal(await getSellerDocumentForStaff(f.db, f.id, 'reviewer'), null);
    const workspace = await sellerDocumentWorkspace(f.db, f.sellerId, user, 'seller');
    assert.equal(workspace.documents.length, 0);
    const tasks = await listReviewTasks(f.db, 'reviewer', f.sellerId);
    assert.equal(tasks.find(row => row.sourceId === f.id)?.status, 'no_longer_needed');
    assert.equal(workspace.history.filter(row => row.action === 'seller.document.withdrawn').length, 1);
    assert.deepEqual(await readRegistration(f.db, 'registration-a'), other);
    assert.deepEqual(f.objects, storage);
  } finally { f.dispose(); }
});

void test('a first bank submission keeps its payout hold when an unrelated wrong ID is removed',async()=>{
  const f=await setup();
  try {
    const {sellerId,db}=f;
    const before=await f.read();
    const id=crypto.randomUUID();
    const {revision}=await sellerBankState(db,sellerId);
    await submitSellerBankDetails(db,{sellerId,actorId:user,revision,now:Date.now(),commandId:crypto.randomUUID(),
      details:{bankName:'Example Bank',bankBranch:'Test branch',payoutBeneficiary:'Test maker',bankAccountNumber:'7654321'},
      document:{id,kind:'bank_verification',objectKey:'private/seller-documents/'+sellerId+'/'+id,originalName:'proof.png',mimeType:'image/png',sizeBytes:42}});
    const pending=await sellerBankState(db,sellerId);
    assert.equal(pending.status,'pending');
    assert.deepEqual((await f.read()).removableFields,['representativeIdentity']);
    const response=await f.put(update(before));
    assert.equal(response.status,200,await response.text());
    assert.deepEqual((await f.read()).documents,{});
    assert.equal((await sellerBankState(db,sellerId)).reference,pending.reference);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM seller_capability_holds WHERE case_id=? AND capability='payouts' AND released_at IS NULL").get(pending.change!.id)!.n,1);
  } finally { f.dispose(); }
});

void test('Super Admin can pause removal on an open form and schedule a later pause', async () => {
  const f = await setup();
  try {
    const before = await f.read();
    const form = update(before);
    const stale = await readControl(f.db, key);
    await f.change('off');
    await assert.rejects(f.db.batch(stale.guards()));
    assert.equal((await f.read()).removalPaused, true);
    assert.deepEqual((await f.read()).removableFields, []);
    const paused = await f.put(form);
    assert.equal(paused.status, 409, await paused.clone().text());
    assert.match(await paused.text(), /paused/);
    assert.deepEqual((await f.read()).documents, before.documents);
    await f.change('on');
    assert.deepEqual((await f.read()).removableFields, ['representativeIdentity']);
    const starts = Date.now() + 90000;
    await f.change('off', starts);
    assert.equal((await readControl(f.db, key, f.sellerId, starts - 1)).enabled, true);
    assert.equal((await readControl(f.db, key, f.sellerId, starts)).enabled, false);
    assert.equal((await f.put(form)).status, 200);
    assert.deepEqual((await f.read()).documents, {});
  } finally { f.dispose(); }
});

void test('a review after opening the form locks the submitted file on direct requests', async () => {
  const f = await setup();
  try {
    const saved = await f.read();
    f.sqlite.prepare("UPDATE seller_profiles SET status='under_review' WHERE id=?").run(f.sellerId);
    await verifySellerDocument(f.db, { sellerId: f.sellerId, documentId: f.id, actorId: 'reviewer',
      reason: 'Review a fictional document for the registration test.', now: Date.now() });
    assert.deepEqual((await f.read()).removableFields, []);
    const blocked = await f.put(update(saved));
    assert.equal(blocked.status, 409, await blocked.clone().text());
    assert.deepEqual((await f.read()).documents, saved.documents);
    assert.ok(await getSellerDocumentForStaff(f.db, f.id, 'reviewer'));
  } finally { f.dispose(); }
});

void test('a registered business can remove a required file, keep other uploads and supply it later', async () => {
  const f = await sellerRegistrationScopeFixture();
  try {
    const owner = 'registration-c';
    f.select(owner);
    const terms = await getRegisteredSellerTerms(f.db);
    const form = new FormData();
    for (const [name, value] of Object.entries({
      ...registrationAddressFixture, email: owner + '@local.hastabazaar.test',
      requestId: crypto.randomUUID(), formVersion: '1', hasBusinessTaxRegistration: 'yes',
      phone: '9866666663', legalName: 'Fictional business', acceptedTerms: 'yes',
      applicationAcknowledgement: 'yes', sellerAgreementContext: terms.context,
    })) form.set(name, value);
    const file = (name: string) => new File([passivePdfFixture('Fictional registration')], name, {type:'application/pdf'});
    form.set('businessRegistration', file('wrong.pdf'));
    form.set('panCertificate', file('keep.pdf'));
    const send = (method: 'POST' | 'PUT') => f.api[method](new Request(url, {
      method, headers: {origin, 'X-Hastabazaar-Actor':owner}, body: form,
    }));
    const created = await send('POST');
    assert.equal(created.status, 201, await created.text());
    form.delete('panCertificate');
    form.set('requestId', crypto.randomUUID());
    form.set('revision', '1');
    form.set('businessRegistration', file('another-wrong-file.pdf'));
    const replaced = await send('PUT');
    assert.equal(replaced.status, 200, await replaced.text());
    const before = await readRegistration(f.db, owner);
    assert.ok(before);
    form.delete('businessRegistration');
    form.set('requestId', crypto.randomUUID());
    form.set('revision', String(before.version));
    form.set('withdrawDocument', before.version + ':businessRegistration');
    const removed = await send('PUT');
    assert.equal(removed.status, 200, await removed.clone().text());
    assert.match(await removed.text(), /Upload Business registration certificate/);
    const after = await readRegistration(f.db, owner);
    assert.ok(after);
    assert.equal(after.ready, false);
    assert.deepEqual(after.documents, {panCertificate: before.documents.panCertificate});
    assert.deepEqual(after.answers, before.answers);
    const review = await getSellerApplicationForReview(f.db, after.sellerId, 'reviewer');
    assert.deepEqual(review?.documents.map(item => item.originalName), ['keep.pdf']);
    assert.equal(review?.documentCount, 1);

    form.delete('withdrawDocument');
    form.set('requestId', crypto.randomUUID());
    form.set('revision', String(after.version));
    form.set('businessRegistration', file('correct.pdf'));
    const supplied = await send('PUT');
    assert.equal(supplied.status, 200, await supplied.text());
    const final = await readRegistration(f.db, owner);
    assert.equal(final?.documents.businessRegistration.originalName, 'correct.pdf');
    assert.deepEqual(final?.documents.panCertificate, before.documents.panCertificate);
  } finally { f.dispose(); }
});
