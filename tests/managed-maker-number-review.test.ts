import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewSellerApplication } from '../lib/db/repositories/seller-applications';
import { activateManagedMakerLive, getManagedLiveActivationReview, managedLiveEligibilityGuards, readManagedLiveEligibility } from '../lib/managed-commerce/live-activation';
import { payoutRegistrationBlocker, payoutRegistrationGuards } from '../lib/payments/payout-registration-readiness';
import { getPublicOfferSet } from '../lib/products/public-offers';
import { translateSqliteSql } from '../lib/runtime/node-bindings';
import { readMakerNumberEvidence, reviewedMakerNumberSql } from '../lib/sellers/managed-id-review';
import { getSellerReadiness } from '../lib/sellers/readiness';
import { getSellerChecklist } from '../lib/sellers/shop-checklist';
import { sellerBankState, submitSellerBankDetails, reviewSellerBankDetails } from '../lib/sellers/bank-details';
import { addReviewedLiveClearance } from './helpers/live-clearance-fixture';
import { publishedLiveMakerFixture } from './helpers/live-maker-offer-fixture';
import { liveMakerFixture } from './helpers/live-maker-fixture';

void test('hosted checks read the same number approval fields as the local checks', () => {
  const query=translateSqliteSql('SELECT '+reviewedMakerNumberSql('s.id','100')+' FROM seller_profiles s');
  for(const field of ['actorRole','managedIdentityDetailId','managedIdentityRevision']) {
    assert.ok(query.includes("JSON_VALUE(number_review.next_json,'$."+field+"')"));
  }
  assert.doesNotMatch(query,/json_extract\(number_review\.next_json/i);
  const other = "SELECT json_extract(another.next_json,'$.actorRole') /* json_extract(number_review.next_json,'$.actorRole') */";
  assert.equal(translateSqliteSql(other),other);
});

void test('an explicitly reviewed ID number allows a maker without a file or PAN to pass separate activation and bank checks', async () => {
  const f = await publishedLiveMakerFixture(true, { includePersonalPan: false, numberOnly: true });
  const {db, sqlite, sellerId, ownerId} = f;
  try {
    const number = await readMakerNumberEvidence(db,sellerId,Date.now());
    assert.equal(number?.reviewed,1);
    const receipt = sqlite.prepare("SELECT next_json FROM audit_logs WHERE subject_id=? AND action='seller.application.approved_for_activation'").get(sellerId);
    assert.equal(JSON.parse(String(receipt?.next_json)).managedIdentityDetailId,number?.detailId);
    assert.doesNotMatch(String(receipt?.next_json),/Fictional-Identity-42/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM seller_documents WHERE seller_id=? AND kind IN ('representative_identity','pan_certificate')").get(sellerId)?.n,0);
    const checklist = await getSellerChecklist(db,sellerId,{ownerId,audience:'seller',now:Date.now()});
    const id = checklist.groups.flatMap(group=>group.items).find(item=>item.id==='representative_identity');
    assert.equal(id?.status,'ok');
    assert.equal(id?.label,'Government ID number');
    const pending = await getManagedLiveActivationReview(db,'reviewer',sellerId);
    assert.ok(pending.blockers.some(b=>b.id==='external_clearance'));
    assert.ok(!pending.blockers.some(b=>b.id==='document:representative_identity'));
    const clearance = await addReviewedLiveClearance(f,'reviewed-number');
    const review = await getManagedLiveActivationReview(db,'reviewer',sellerId);
    assert.equal(review.readyForActivation,true,JSON.stringify(review.blockers));
    await activateManagedMakerLive(db,f.ctx('activate-number',String(review.participationVersion)),{
      sellerId,readinessDigest:review.readinessDigest,clearanceId:clearance.clearanceId,
      reason:'Confirm the reviewed maker number, approved product and current clearance.',
    });
    const now = Date.now();
    const live = await readManagedLiveEligibility(db,sellerId,now);
    assert.ok(live.proof,JSON.stringify(live.blockers));
    await db.batch(await managedLiveEligibilityGuards(db,live.proof,now));
    assert.equal((await getPublicOfferSet(db,f.productId))?.orderable,true);
    assert.equal((await getSellerReadiness(db,sellerId)).payouts,false);
    sqlite.prepare("INSERT INTO seller_registration_intakes (seller_id,user_id,version,answers_json,documents_json,review_ready,updated_at) VALUES(?,?,1,'{}','{}',1,?)").run(sellerId, ownerId, now);
    assert.match(await payoutRegistrationBlocker(db,sellerId,'managed',now) ?? '',/beneficiary/);
    const state=await sellerBankState(db,sellerId), bankFile='bank-number-review';
    await submitSellerBankDetails(db,{sellerId,actorId:ownerId,revision:state.revision,now:Date.now(),
      details:{payoutBeneficiary:'Fictional Live Maker',bankName:'Fictional Bank',bankBranch:'Fictional branch',bankAccountNumber:'TEST-MANAGED-001'},
      document:{id:bankFile,kind:'bank_verification',objectKey:'private/seller-documents/'+sellerId+'/'+bankFile,originalName:'bank.png',mimeType:'image/png',sizeBytes:20}});
    const bank=await sellerBankState(db,sellerId);
    await reviewSellerBankDetails(db,{sellerId,actorId:'reviewer',revision:bank.revision,reference:'FICTIONAL-INDEPENDENT-BENEFICIARY',
      reason:'Review the original identity and account.',ownershipBasis:'same_person',identityEvidenceConfirmed:true,releaseBankHold:true,commandId:'bank-number-checked',now:Date.now()});
    assert.equal(await payoutRegistrationBlocker(db,sellerId,'managed',Date.now()),null);
    await db.batch(payoutRegistrationGuards(db,sellerId,'managed'));
    await assert.rejects(db.batch(payoutRegistrationGuards(db,sellerId,'registered')));
  } finally { f.dispose(); }
});

void test('approval of one maker number never approves a changed number, and a fresh Super Admin check is required', async () => {
  const f=await liveMakerFixture(true,false,true);
  const {db,sqlite,sellerId}=f;
  try {
    const old = await readMakerNumberEvidence(db,sellerId,Date.now());
    assert.ok(old?.reviewed);
    const change=(id:string,value:string,documentId:string|null=null)=>sqlite.prepare(`INSERT INTO managed_maker_application_details
      (id,seller_id,government_id_type,government_id_description,personal_pan,identity_document_id,agreement_version,agreement_accepted_at,
       agreement_accepted_by,agreement_snapshot_json,created_at,agreement_language,agreement_form_version_id)
      SELECT ?,seller_id,government_id_type,?,NULL,?,agreement_version,agreement_accepted_at,agreement_accepted_by,
        agreement_snapshot_json,?,agreement_language,agreement_form_version_id FROM managed_maker_application_details WHERE id=?`)
      .run(id,value,documentId,Date.now(),old.detailId);
    change('later-number','UPDATED-ID-42');
    assert.equal((await readMakerNumberEvidence(db,sellerId,Date.now()))?.reviewed,0);
    const waiting=await getSellerReadiness(db,sellerId);
    assert.equal(waiting.checks.find(c=>c.id==='identity')?.status,'waiting_review');
    const verify=(managedIdentityDetailId:string,actorId='reviewer')=>reviewSellerApplication(db,{
      sellerId,actorId,action:'review_maker_number',reason:'Check the submitted identity and the new number.',
      requestId:'review-fresh-id',now:Date.now(),managedIdentityDetailId,
    });
    await assert.rejects(verify(old.detailId),/changed/);
    await assert.rejects(verify('later-number',f.ownerId),/permission/);
    f.setBeforeBatch(()=>{ change('newer-number','UPDATED-ID-43'); });
    await assert.rejects(verify('later-number'),/changed/);
    assert.equal((await readMakerNumberEvidence(db,sellerId,Date.now()))?.reviewed,0);
    assert.equal((await verify('newer-number')).to,'id_reviewed');
    assert.equal((await readMakerNumberEvidence(db,sellerId,Date.now()))?.reviewed,1);
    await assert.rejects(verify('newer-number'),/already checked/);
    const evidence=sqlite.prepare("SELECT next_json FROM audit_logs WHERE subject_id=? AND action='seller.maker_id_number.reviewed'").get(sellerId);
    assert.doesNotMatch(String(evidence?.next_json),/UPDATED-ID/);
    change('renewed-agreement','UPDATED-ID-43');
    assert.equal((await readMakerNumberEvidence(db,sellerId,Date.now()))?.reviewed,1);
    sqlite.prepare(`INSERT INTO seller_documents (id,seller_id,kind,object_key,original_name,mime_type,size_bytes,status,uploaded_at)
      VALUES('optional-id',?,'representative_identity',?,'optional.png','image/png',20,'pending',?)`)
      .run(sellerId,'private/seller-documents/'+sellerId+'/optional-id',Date.now());
    change('with-optional-file','UPDATED-ID-43','optional-id');
    const uploaded=await readMakerNumberEvidence(db,sellerId,Date.now());
    assert.equal(uploaded?.documentId,'optional-id');
    assert.equal(uploaded?.reviewed,1);
    assert.equal((await getSellerReadiness(db,sellerId)).checks.find(c=>c.id==='identity')?.status,'ready');
    assert.equal(sqlite.prepare("SELECT status FROM seller_documents WHERE id='optional-id'").get()?.status,'pending');
  } finally { f.dispose(); }
});
