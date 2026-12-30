import assert from 'node:assert/strict';
import test from 'node:test';
import { readAccountingSources } from '../lib/accounting/source-queries';
import { controlPanel } from '../lib/control-centre/management';
import { controlStatus, setupNote } from '../lib/control-centre/operational-status';
import { collectIncentivePrivacyData } from '../lib/incentives/privacy';
import { reviewRewardFixture } from './helpers/review-rewards-fixture';
import { claim } from './helpers/loyalty-fixture';
import { claimDailyPoints, getRewards, redeemPoints } from '../lib/db/repositories/loyalty';
import { reviewRewardsReady } from '../lib/incentives/review-reward-funding';
import { claimReviewPoints, reviewClaimState } from '../lib/incentives/review-rewards';
import { getLoyaltyAdminReport } from '../lib/db/repositories/incentive-reporting';

void test('review points preserve daily claims, post equal awards, reconcile, and convert to actual wallet credit',async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  const {db,sqlite}=f;
  const now=Date.now();
  assert.equal(await reviewRewardsReady(db,f.rule,now),false);
  await assert.rejects(f.configure(),/funded loyalty/);
  assert.equal(await reviewRewardsReady(db,f.rule,f.rule.reviewEndsAt),false);
  const previous=await claimDailyPoints(db,claim('legacy-daily',1,'customer',now));
  await f.install();
  assert.equal(await reviewRewardsReady(db,f.rule,now),true);
  await f.configure();
  const awards=(reviewId:string,requestId='claim-'+reviewId)=>claimReviewPoints(db,{userId:'customer',authSubject:'customer',reviewId,requestId,now:Date.now()});
  const low=await f.submit('one',1);
  const high=await f.submit('five',5);
  const over=await f.submit('over');
  await assert.rejects(awards(low));
  for (const id of [low,high,over]) await f.decide(id);
  const first=await awards(low);
  assert.equal(first.awardedPoints,50);
  assert.deepEqual(await awards(low),first);
  await assert.rejects(awards(low,'another-key'));
  const second=await awards(high);
  assert.equal(second.awardedPoints,first.awardedPoints);
  assert.equal(second.balancePoints,110);
  await assert.rejects(awards(over));
  assert.deepEqual(await claimDailyPoints(db,claim('legacy-daily',1,'customer',now)),previous);
  const reward=await getRewards(db,'customer',Date.now());
  assert.equal(reward.claimedToday,true);
  assert.deepEqual(reward.history.map(row=>row.kind),['review_reward','review_reward','daily_claim']);
  const redemption=await redeemPoints(db,{...claim('exchange-review',1,'customer',Date.now()),formVersionId:'account.points-redemption-v1',points:100});
  assert.equal(redemption.creditPaisa,1000);
  assert.equal(redemption.balancePoints,10);
  assert.equal((await getRewards(db,'customer',Date.now())).walletBalancePaisa,1000);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM loyalty_daily_claims').get()?.n,1);
  assert.throws(()=>sqlite.exec('UPDATE review_points_awards SET awarded_points=1000'));
  assert.throws(()=>sqlite.exec('UPDATE loyalty_accounts SET balance_points=0'));
  await f.configure({mode:'paused'});
  await f.decide(low,'hide');
  assert.deepEqual(await awards(low),first);
  assert.equal((await reviewClaimState(db,'customer',low))?.state,'earned');
  const report=await getLoyaltyAdminReport(db,{id:'reviewer',authSubject:'reviewer'});
  assert.equal(report.totals.issuedPoints,110);
  assert.equal(report.totals.outstandingPoints,10);
  assert.equal(report.activity.filter(row=>row.kind==='review_reward').length,2);
  const book=await readAccountingSources(db,{section:'incentives',period:'all',fromAt:0,toExclusive:Date.now()+10000,pageSize:50,cursor:null},Date.now(),'local_staging');
  assert.deepEqual(book.rows.filter(row=>row.sourceKind==='review_reward').map(row=>row.points),['50','50']);
  assert.equal((await collectIncentivePrivacyData(db,'customer')).reviewAwards?.length,2);
  assert.equal((await collectIncentivePrivacyData(db,'foreign')).reviewAwards,undefined);
});

void test('Control Centre checks review caps and the Nepal start time even when shared points remain', async (t) => {
  const f = await reviewRewardFixture();
  t.after(() => f.dispose());
  const { db } = f;
  const { reviewFundingStatus } = await import('../lib/incentives/review-reward-funding');
  await f.install();
  await f.configure({ reviewDailyPoints: 50, reviewTotalPoints: 100 });
  const reviewId = await f.submit('limit');
  await f.decide(reviewId);
  const now = Date.now();
  await claimReviewPoints(db, {
    userId: 'customer', authSubject: 'customer', reviewId, requestId: 'limit-check', now,
  });
  const funding = await reviewFundingStatus(db, now);
  const setup = { rewardLedger: true, funding };
  const { settings } = await controlPanel(db, now);
  const rule = settings.reviewRewards.rule;
  assert.equal(funding.availableToday, 950);
  assert.deepEqual(funding.reviewIssued, { today: 50, total: 50 });
  assert.equal(await reviewRewardsReady(db, rule, now), false);
  assert.match(controlStatus(settings, 'reviewRewards', now, setup).detail, /daily review limit/);
  assert.equal(controlStatus(settings, 'reviewRewards', funding.nextDayAt, setup).status, 'Allowed');
  const smaller = { ...rule, reviewTotalPoints: 99 };
  assert.equal(await reviewRewardsReady(db, smaller, funding.nextDayAt), false);
  assert.match(setupNote('reviewRewards', setup, funding.nextDayAt, smaller)!, /total review limit/);
  await f.configure({ reviewStartsAt: funding.nextDayAt });
  const future = (await controlPanel(db, now)).settings;
  assert.equal(controlStatus(future, 'reviewRewards', funding.nextDayAt - 1, setup).status, 'Unavailable');
  assert.equal(controlStatus(future, 'reviewRewards', funding.nextDayAt, setup).status, 'Allowed');
});

void test('review eligibility is rechecked at commit and no activity credit is manufactured for an unqualified item',async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  const {db,sqlite}=f;
  await f.install();
  await f.configure();
  const award=(reviewId:string,actor='customer',key='claim-'+reviewId)=>claimReviewPoints(db,{
    reviewId,userId:actor,authSubject:actor,requestId:key,now:Date.now(),
  });
  const open=await f.submit('waiting',3,1);
  const optedOut=await f.submit('skipped',5,25,false);
  const rejected=await f.submit('bad');
  const hidden=await f.submit('hidden');
  const refund=await f.submit('refund');
  const race=await f.submit('race');
  const frozen=await f.submit('frozen');
  for (const review of [open,optedOut,hidden,refund,race,frozen]) await f.decide(review);
  await f.decide(rejected,'reject');
  await f.decide(hidden,'hide');
  assert.equal((await reviewClaimState(db,'customer',open))?.state,'waiting');
  for (const review of [open,optedOut,rejected,hidden]) await assert.rejects(award(review));
  await assert.rejects(award(race,'foreign'));
  await f.configure({mode:'paused'});
  await assert.rejects(award(frozen));
  await f.configure();
  f.setBeforeBatch(()=>void sqlite.prepare("UPDATE orders SET payment_status='refunded' WHERE id='order-refund'").run());
  await assert.rejects(award(refund));
  f.setBeforeBatch(()=>void sqlite.prepare(`INSERT INTO return_requests(id,order_item_id,reason,detail,status,quantity,requested_at)
    VALUES('late-return','race','damaged','Item returned before claiming.','resolved',1,?)`).run(Date.now()));
  await assert.rejects(award(race));
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM return_requests WHERE order_item_id='race'").get()?.n,1);
  assert.equal(sqlite.prepare("SELECT payment_status p FROM orders WHERE id='order-refund'").get()?.p,'refunded');
  assert.equal(sqlite.prepare('SELECT count(*) n FROM review_points_awards').get()?.n,0);
  assert.equal(sqlite.prepare('SELECT issued_points n FROM loyalty_config').get()?.n,0);
  await f.configure({reviewDailyPoints:50,reviewTotalPoints:50});
  f.setBeforeBatch(()=>void sqlite.prepare(`UPDATE marketplace_settings SET value=json_set(value,'$.rule.mode','paused') WHERE "key"='control:reviewRewards'`).run());
  await assert.rejects(award(frozen));
  assert.equal(sqlite.prepare('SELECT count(*) n FROM review_points_awards').get()?.n,0);
  await f.configure({reviewDailyPoints:50,reviewTotalPoints:50});
  const replay=await Promise.all([award(frozen),award(frozen)]);
  assert.deepEqual(replay[0],replay[1]);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM review_points_awards').get()?.n,1);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM notification_messages WHERE related_type='review_points' AND channel='in_app' AND recipient_user_id='customer'").get()?.n,1);
  assert.equal(await reviewRewardsReady(db,{...f.rule,reviewDailyPoints:50,reviewTotalPoints:50},Date.now()+86_400_000),false);
  assert.equal((await getRewards(db,'customer',Date.now())).claimedToday,false);
  assert.equal((await claimDailyPoints(db,claim('after-review',1,'customer',Date.now()))).balancePoints,60);
  assert.equal(sqlite.prepare('SELECT count(*) n FROM loyalty_daily_claims').get()?.n,1);
  await assert.rejects(award(race,'customer','claim-'+frozen));
});

void test('funding is checked at save and at opt-in, and a failing confirmation rolls back every posting',async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  const {db,sqlite}=f;
  const {reviewFundingStatus}=await import('../lib/incentives/review-reward-funding');
  const {reviewRewardInbox,reviewOffer}=await import('../lib/incentives/review-rewards');
  const {createProductReview}=await import('../lib/db/repositories/customers');
  await f.install();
  const pause=()=>sqlite.exec('UPDATE loyalty_config SET paused=1');
  const start=()=>sqlite.exec('UPDATE loyalty_config SET paused=0');
  f.setBeforeBatch(pause);
  await assert.rejects(f.configure());
  assert.equal((await reviewFundingStatus(db)).state,'paused');
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM marketplace_settings WHERE key='control:reviewRewards'").get()?.n,0);
  start();
  await f.configure();
  f.item('stale');
  const offer=await reviewOffer(db,'customer','stale');
  assert.ok(offer);
  f.setBeforeBatch(pause);
  await assert.rejects(createProductReview(db,{userId:'customer',productId:'cup',orderItemId:'stale',rating:5,
    title:'',body:'',requestId:'stale-request',now:Date.now(),rewardOffer:JSON.stringify(offer)}));
  assert.equal(sqlite.prepare('SELECT count(*) n FROM product_reviews').get()?.n,0);
  start();
  const id=await f.submit('paid');
  assert.equal(await reviewOffer(db,'customer','paid'),null);
  assert.equal((await reviewRewardInbox(db,'customer')).rows[0].state,'pending');
  assert.equal((await reviewRewardInbox(db,'foreign')).rows.length,0);
  await f.decide(id);
  assert.equal((await reviewRewardInbox(db,'customer')).rows[0].state,'published');
  const award=()=>claimReviewPoints(db,{reviewId:id,userId:'customer',authSubject:'customer',requestId:'same-retry',now:Date.now()});
  const balances=()=>sqlite.prepare(`SELECT (SELECT COUNT(*) FROM review_points_awards) AS awards,
    (SELECT COUNT(*) FROM notification_messages WHERE related_type='review_points') AS notices,
    (SELECT COUNT(*) FROM loyalty_accounts) AS accounts,
    (SELECT COUNT(*) FROM loyalty_day_issuance) AS days,
    (SELECT issued_points FROM loyalty_config) AS issued`).get();
  const before=balances();
  sqlite.exec("CREATE TRIGGER fail_review_notification BEFORE INSERT ON notification_messages WHEN NEW.related_type='review_points' BEGIN SELECT RAISE(ABORT,'Test failure'); END;");
  await assert.rejects(award());
  assert.deepEqual(balances(),before);
  sqlite.exec('DROP TRIGGER fail_review_notification');
  assert.equal((await award()).awardedPoints,50);
  assert.equal((await reviewRewardInbox(db,'customer')).rows.length,0);
  const available=await reviewFundingStatus(db);
  assert.equal(available.availableToday,950);
  assert.equal(available.availableTotal,9950);
  assert.equal(available.state,'active');
});

void test('future or conflicting delivery evidence, negative return windows, a free order and an altered submission never fund points',async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  const {db,sqlite}=f;
  const {reviewOffer}=await import('../lib/incentives/review-rewards');
  await f.install();
  await f.configure();
  f.item('future',-1);
  f.item('multiple');
  f.item('free');
  f.item('negative');
  sqlite.exec(`INSERT INTO order_item_status_events(id,order_item_id,from_status,to_status,note,request_id,created_at)
     VALUES('alternate','multiple','dispatched','delivered','Ambiguous evidence','alternate',12345678);
     UPDATE orders SET grand_total_paisa=0 WHERE id='order-free';
     UPDATE orders SET return_policy_snapshot_json=json_set(return_policy_snapshot_json,'$.generalRequestWindowDays',-1) WHERE id='order-negative'`);
  for(const id of ['future','multiple','free','negative'])assert.equal(await reviewOffer(db,'customer',id),null,id);
  const id=await f.submit('changed');
  await f.decide(id);
  f.setBeforeBatch(()=>void sqlite.prepare(`UPDATE audit_logs SET next_json=json_set(next_json,'$.reviewReward.revision','other')
     WHERE action='review.submitted' AND subject_id=?`).run(id));
  await assert.rejects(claimReviewPoints(db,{userId:'customer',authSubject:'customer',reviewId:id,requestId:'changed-prior',now:Date.now()}));
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM review_points_awards').get()?.n,0);
});

void test('an approved schedule becomes effective on the review claim itself without a daily claim',async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  const {db,sqlite}=f;
  const {ctx,TERMS}=await import('./helpers/loyalty-fixture');
  const {saveLoyaltyDraft,publishLoyalty}=await import('../lib/db/repositories/loyalty');
  const {reviewFundingStatus}=await import('../lib/incentives/review-reward-funding');
  await f.install();
  await f.configure();
  const reviewId=await f.submit('scheduled');
  await f.decide(reviewId);
  const boundary=Date.now()-1_000;
  const version=Number(sqlite.prepare('SELECT version FROM loyalty_config').get()?.version);
  const context=(requestId:string,version:number)=>({...ctx(requestId,version,'reviewer'),now:boundary-60_000});
  const draft=await saveLoyaltyDraft(db,context('points-schedule-draft',version),{...TERMS,dailyBudgetPoints:800,startsAt:boundary});
  const published=await publishLoyalty(db,context('points-schedule-live',draft.version));
  assert.equal(published.scheduledRevision,2);
  assert.equal((await reviewFundingStatus(db)).availableToday,800);
  assert.equal((await reviewClaimState(db,'customer',reviewId))?.state,'ready');
  assert.equal(sqlite.prepare('SELECT current_revision FROM loyalty_config').get()?.current_revision,1);
  await claimReviewPoints(db,{userId:'customer',authSubject:'customer',reviewId,requestId:'first-after-midnight',now:Date.now()});
  assert.equal(sqlite.prepare('SELECT revision FROM review_points_awards').get()?.revision,2);
  assert.equal(sqlite.prepare('SELECT current_revision FROM loyalty_config').get()?.current_revision,2);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE action='loyalty.schedule_activated'").get()?.n,1);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM loyalty_daily_claims").get()?.n,0);
});

void test('buyer photo disclosures survive a pause, without exposing the offer receipt or customer identity',async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  const {db}=f;
  const {reviewOffer}=await import('../lib/incentives/review-rewards');
  const {createProductReview}=await import('../lib/db/repositories/customers');
  const {reviewGallery}=await import('../lib/reviews/tools');
  const {getReviewExtras}=await import('../lib/db/repositories/review-extras');
  await f.install();
  await f.configure();
  f.item('photo');
  const offer=await reviewOffer(db,'customer','photo');
  assert.ok(offer);
  const id=await createProductReview(db,{userId:'customer',productId:'cup',orderItemId:'photo',rating:1,
    title:'',body:'',requestId:'photo-submit',now:Date.now(),rewardOffer:JSON.stringify(offer),
    photos:[{id:'test-photo',objectKey:'private/review-photos/test-photo',mimeType:'image/jpeg',sizeBytes:42,sortOrder:0}]});
  await f.decide(id);
  await f.configure({mode:'paused'});
  assert.equal((await getReviewExtras(db,[id])).offered.has(id),true);
  assert.deepEqual(await reviewGallery(db,'cup'),{ids:['test-photo'],offered:['test-photo'],page:1,total:1,pages:1});
  await f.decide(id,'hide');
  assert.equal(await reviewGallery(db,'cup'),null);
});

void test('a changed consent cannot reuse the old submission and an incomplete posting trigger blocks new awards',async t=>{
  const f=await reviewRewardFixture();
  t.after(()=>f.dispose());
  const {db,sqlite}=f;
  const {reviewOffer}=await import('../lib/incentives/review-rewards');
  const {createProductReview}=await import('../lib/db/repositories/customers');
  await f.install();
  await f.configure();
  f.item('receipt');
  const rewardOffer=JSON.stringify(await reviewOffer(db,'customer','receipt'));
  const input={userId:'customer',productId:'cup',orderItemId:'receipt',rating:3,title:'',body:'',requestId:'saved-choice',now:Date.now(),rewardOffer};
  const id=await createProductReview(db,input);
  assert.equal(await createProductReview(db,input),id);
  await assert.rejects(createProductReview(db,{...input,rewardOffer:undefined}),/different review values/);
  await f.decide(id);
  sqlite.exec('DROP TRIGGER review_points_post; CREATE TRIGGER review_points_post AFTER INSERT ON review_points_awards BEGIN SELECT 1; END;');
  assert.equal(await reviewRewardsReady(db,f.rule,Date.now()),false);
  await assert.rejects(claimReviewPoints(db,{userId:'customer',authSubject:'customer',reviewId:id,requestId:'incomplete-ledger',now:Date.now()}));
  assert.equal(sqlite.prepare('SELECT count(*) n FROM review_points_awards').get()?.n,0);
});
