import assert from 'node:assert/strict';
import test from 'node:test';
import { payoutRegistrationBlocker, payoutRegistrationGuards } from '../lib/payments/payout-registration-readiness';
import { verifiedIdentitySql } from '../lib/sellers/protected-change-policy';
import { getSellerReadiness } from '../lib/sellers/readiness';
import { readChecklistDocuments } from '../lib/sellers/shop-checklist-evidence';
import { companyStoreMakerFixture } from './helpers/company-store-maker-fixture';
import { verifiedPayoutSources } from './helpers/verified-payout-sources';

async function maker() {
  const f = await companyStoreMakerFixture();
  assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row => row.file === ''));
  f.sqlite.prepare(`INSERT INTO seller_registration_intakes
    (seller_id,user_id,version,answers_json,documents_json,review_ready,updated_at)
    VALUES(?,?,1,'{}','{}',1,?)`).run(f.sellerId, f.actorId, f.now);
  const {beneficiaryReference} = await verifiedPayoutSources(f, f.sellerId);
  const addPan = (validUntil: number | null) => f.sqlite.prepare(`INSERT INTO seller_documents
    (id,seller_id,kind,object_key,original_name,mime_type,size_bytes,status,uploaded_at,reviewed_by,reviewed_at,valid_until)
    VALUES('maker-pan',?,'pan_certificate','private/seller-documents/maker/pan','pan.png','image/png',20,'verified',?,'reviewer',?,?)`)
    .run(f.sellerId, f.now, f.now + 1, validUntil);
  return {...f, beneficiaryReference, addPan};
}

void test('a maker can pass payout checks without personal PAN only on the managed route', async () => {
  const f = await maker();
  const {db, sellerId, sqlite, beneficiaryReference} = f;
  try {
    const now = Date.now();
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM seller_documents WHERE seller_id=? AND kind='pan_certificate'").get(sellerId)?.n, 0);
    for (const model of ['managed', 'fixed'] as const) {
      assert.equal(await payoutRegistrationBlocker(db, sellerId, model, now, beneficiaryReference), null);
      await db.batch(payoutRegistrationGuards(db, sellerId, model, beneficiaryReference));
      await assert.rejects(db.batch(payoutRegistrationGuards(db, sellerId, model, 'BENEFICIARY:wrong')));
    }
    const guards = payoutRegistrationGuards(db, sellerId, 'managed', beneficiaryReference);
    sqlite.prepare('UPDATE seller_registration_intakes SET review_ready=0 WHERE seller_id=?').run(sellerId);
    assert.match(await payoutRegistrationBlocker(db, sellerId, 'managed', now) ?? '', /remaining seller registration/);
    await assert.rejects(db.batch(guards));
    sqlite.prepare('UPDATE seller_registration_intakes SET review_ready=1 WHERE seller_id=?').run(sellerId);
    sqlite.prepare("UPDATE seller_participation_profiles SET participation_route='registered_seller' WHERE seller_id=?").run(sellerId);
    for (const model of ['managed', 'fixed'] as const) {
      assert.match(await payoutRegistrationBlocker(db, sellerId, model, now) ?? '', /PAN/);
      await assert.rejects(db.batch(payoutRegistrationGuards(db, sellerId, model)));
    }
  } finally { f.dispose(); }
});

void test('personal PAN cannot replace an expired government ID or suppress its renewal notice', async () => {
  const f = await maker();
  const {db, sellerId, sqlite} = f;
  try {
    const now = Date.now();
    const expiry = now + 86_400_000;
    f.addPan(expiry + 1);
    sqlite.prepare("UPDATE seller_documents SET valid_until=? WHERE seller_id=? AND kind='representative_identity'").run(expiry, sellerId);
    const docs = await readChecklistDocuments(db, sellerId, now);
    assert.deepEqual(docs.filter(d => d.qualifiedExpiry).map(d => d.kind), ['representative_identity']);
    const identity = (at: number) => sqlite.prepare(`SELECT ${verifiedIdentitySql('?', at)} AS ready`).get(sellerId)?.ready;
    assert.equal(identity(now), 1);
    assert.equal(identity(expiry), 0);
    const guards = payoutRegistrationGuards(db, sellerId, 'managed');
    sqlite.prepare("UPDATE seller_documents SET valid_until=? WHERE seller_id=? AND kind='representative_identity'").run(now, sellerId);
    await assert.rejects(db.batch(guards));
    assert.match(await payoutRegistrationBlocker(db, sellerId, 'managed', now) ?? '', /government ID/);
    const readiness = await getSellerReadiness(db, sellerId, now);
    assert.equal(readiness.checks.find(c => c.id === 'identity')?.status, 'action_needed');
    for (const capability of ['newOrders', 'payouts']) {
      assert.ok(readiness.blockers.some(b => b.capability === capability && b.sourceId.startsWith('identity:')));
    }
  } finally { f.dispose(); }
});
