import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { createProductReview, listReviewsForModeration, moderateProductReview, publishedReviewPage } from '../lib/db/repositories/customers';
import { getReviewExtras, getReviewPhotoAccess, saveSellerReply } from '../lib/db/repositories/review-extras';
import { helpfulStates, ownReviewTools, pendingReviewEdits, qualitySummary, reviewGallery, reviewReminders, snoozeMs } from '../lib/reviews/tools';
import { saveReviewAction } from '../lib/reviews/actions';
import { seedCheckoutBuyer } from './helpers/checkout-contact';
import { deliveredLiveFinancialFixture } from './helpers/live-financial-lifecycle-fixture';

void test('verified photos, votes, text changes and private feedback respect controls and existing orders', {timeout: 180000}, async t => {
  const f = await deliveredLiveFinancialFixture();
  t.after(() => { globalThis.publicCheckoutActor = null; f.dispose(); });
  const reply = { reviewId: 'missing', sellerId: 'other', actorId: 'owner', requestId: 'rejected-reply',
    version: 0, body: 'We are glad you enjoyed it.', now: Date.now() };
  await assert.rejects(saveSellerReply(f.db, {...reply, body: 'Short'}), /10 to 2,000 characters/);
  await assert.rejects(saveSellerReply(f.db, {...reply, version: -1}), /check the latest reply/);
  await assert.rejects(saveSellerReply(f.db, reply), /Only the seller of this product/);
  globalThis.publicCheckoutDb = f.db;
  const voter = 'other-customer';
  await seedCheckoutBuyer(f.db, voter, voter + '@local.hastabazaar.test', '9811111122');
  const api = await import('../app/api/reviews/[id]/actions/route');
  const call = (id: string, actor: string, data: object, intended = actor) => {
    globalThis.publicCheckoutActor = {userId: actor, authSubject: actor, email: actor + '@local.hastabazaar.test'};
    return api.POST(new Request('https://public-checkout.test/api/reviews/' + id + '/actions', {
      method: 'POST', headers: {'content-type': 'application/json', 'x-hastabazaar-actor': intended}, body: JSON.stringify(data),
    }), {params: Promise.resolve({id})});
  };
  const change = async (key: 'reviewHelpful' | 'reviewGallery' | 'reviewEdits' | 'reviewService' | 'reviewReminders' | 'reviews', mode: 'paused' | 'on', starts: number | null = null) => {
    const {setting} = await readControl(f.db, key);
    await saveControl(f.db, 'reviewer', {key, revision: setting.revision, currentStart: setting.planned?.at ?? null,
      starts, rule: {mode, shops: [], checks: []}, reason: 'Check the new customer review tool.'});
  };
  const reminders = (now = Date.now()) => reviewReminders(f.db, f.buyerId, now);
  assert.equal((await reminders()).has(f.orderId), true);
  assert.equal((await reviewReminders(f.db, voter)).size, 0);
  const prompt = {kind: 'reminder', choice: 'later', previous: null, requestId: crypto.randomUUID()};
  await change('reviewReminders', 'paused');
  assert.equal((await reminders()).size, 0);
  assert.equal((await call(f.orderId, f.buyerId, prompt)).status, 409);
  await change('reviewReminders', 'on');
  assert.equal((await call(f.orderId, voter, prompt)).status, 409);
  assert.equal((await call(f.orderId, f.buyerId, prompt)).status, 200);
  assert.equal((await call(f.orderId, f.buyerId, prompt)).status, 200);
  assert.equal((await reminders()).size, 0);
  const when = Number(f.sqlite.prepare("SELECT created_at FROM audit_logs WHERE action='review.remind_later'").get()!.created_at);
  assert.equal((await reminders(when + snoozeMs - 1)).size, 0);
  assert.ok((await reminders(when + snoozeMs)).get(f.orderId));
  const scores = {kind: 'quality', service: 2, delivery: 5, requestId: crypto.randomUUID()};
  assert.equal((await call(f.orderItemId, voter, scores)).status, 409);
  await change('reviews', 'paused');
  assert.equal((await call(f.orderItemId, f.buyerId, scores)).status, 409);
  await change('reviews', 'on');
  assert.equal((await call(f.orderItemId, f.buyerId, {...scores, service: 0})).status, 400);
  assert.equal((await call(f.orderItemId, f.buyerId, scores)).status, 200);
  assert.equal((await call(f.orderItemId, f.buyerId, {...scores, requestId: crypto.randomUUID()})).status, 409);
  await change('reviewService', 'paused');
  assert.equal((await call(f.orderItemId, f.buyerId, scores)).status, 200);
  assert.deepEqual({...await qualitySummary(f.db)}, {serviceCount: 1, service: 2, deliveryCount: 1, delivery: 5});
  assert.equal((await ownReviewTools(f.db, f.orderId, voter)).size, 0);
  assert.equal((await publishedReviewPage(f.db, f.productId)).rating.count, 0);
  const reviewId = await createProductReview(f.db, {
    userId: f.buyerId, productId: f.productId, orderItemId: f.orderItemId, rating: 3, title: 'First thoughts',
    body: 'The handle is small.', requestId: crypto.randomUUID(), now: Date.now(),
    photos: [{id: 'fixture-one', objectKey: 'private/review-photos/fixture-one', mimeType: 'image/jpeg', sizeBytes: 42, sortOrder: 0}],
  });
  const moderate = async (action: 'publish' | 'hide') => moderateProductReview(f.db, {reviewId, actorId: 'reviewer',
    action, note: 'Independent staff checked the photo and wording.', requestId: crypto.randomUUID(), now: Date.now()});
  const gallery = () => reviewGallery(f.db, f.productId);
  const state = async () => (await helpfulStates(f.db, [reviewId], voter)).get(reviewId);
  const own = async () => (await ownReviewTools(f.db, f.orderId, f.buyerId)).get(f.orderItemId)?.review;
  assert.equal(await gallery(), null);
  assert.equal(await state(), undefined);
  assert.equal((await reminders(when + snoozeMs)).size, 0);
  await moderate('publish');
  assert.deepEqual(await gallery(), {ids: ['fixture-one'], page: 1, pages: 1, total: 1});
  assert.equal(await reviewGallery(f.db, 'another-product'), null);
  await change('reviewGallery', 'paused');
  assert.equal(await gallery(), null);
  assert.equal((await getReviewExtras(f.db, [reviewId])).photos.length, 1);
  await change('reviewGallery', 'on');
  const version = (await state())!.version;
  const vote = {kind: 'helpful', selected: true, previous: null, version, requestId: crypto.randomUUID()};
  assert.equal((await call(reviewId, voter, vote, f.buyerId)).status, 403);
  assert.equal((await call(reviewId, f.buyerId, vote)).status, 403);
  const race = Object.create(f.db) as D1Database;
  race.batch = async <T>(statements: D1PreparedStatement[]) => {
    await change('reviewHelpful', 'paused');
    return f.db.batch<T>(statements);
  };
  await assert.rejects(saveReviewAction(race, voter, reviewId, vote), /changed/);
  assert.equal((await state())!.count, 0);
  assert.equal((await call(reviewId, voter, vote)).status, 409);
  await change('reviewHelpful', 'on');
  const starts = Date.now() + 550;
  await change('reviewHelpful', 'paused', starts);
  const acrossStart = Object.create(f.db) as D1Database;
  acrossStart.batch = async <T>(statements: D1PreparedStatement[]) => {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, starts - Date.now()) + 25));
    return f.db.batch<T>(statements);
  };
  await assert.rejects(saveReviewAction(acrossStart, voter, reviewId, vote), /changed/);
  assert.equal((await state())!.count, 0);
  await change('reviewHelpful', 'on');
  const saved = await call(reviewId, voter, vote);
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.doesNotMatch(await saved.text(), /customer_id|actor_id|@|review-photos/);
  assert.equal((await state())!.count, 1);
  assert.equal((await call(reviewId, voter, {...vote, requestId: crypto.randomUUID()})).status, 409);
  await change('reviewHelpful', 'paused');
  assert.equal((await call(reviewId, voter, vote)).status, 200);
  const undo = {...vote, requestId: crypto.randomUUID(), previous: (await state())!.previous, selected: false};
  assert.equal((await call(reviewId, voter, undo)).status, 200);
  assert.equal((await state())!.count, 0);
  await change('reviewHelpful', 'on');
  const again = {...vote, previous: (await state())!.previous, requestId: crypto.randomUUID()};
  assert.equal((await call(reviewId, voter, again)).status, 200);
  const edit = {kind: 'edit', version, previous: null, title: 'A small handle', body: 'This is my amended review.', requestId: crypto.randomUUID()};
  assert.equal((await call(reviewId, voter, edit)).status, 403);
  assert.equal((await call(reviewId, f.buyerId, {...edit, rating: 5})).status, 400);
  assert.equal((await call(reviewId, f.buyerId, edit)).status, 200);
  const pending = (await pendingReviewEdits(f.db, [reviewId])).get(reviewId)!;
  assert.deepEqual((await listReviewsForModeration(f.db, 10, 'edits')).map(row => row.id), [reviewId]);
  assert.equal(pending.body, edit.body);
  assert.equal((await own())?.action, 'review.edit_sent');
  const publicPage = () => publishedReviewPage(f.db, f.productId);
  assert.equal((await publicPage()).reviews[0].body, 'The handle is small.');
  await change('reviewEdits', 'paused');
  assert.equal((await call(reviewId, f.buyerId, edit)).status, 200);
  const decision = {kind: 'decision', previous: pending.proposal, publish: false, requestId: crypto.randomUUID(),
    reason: 'The proposed wording needs a small change.'};
  await assert.rejects(saveReviewAction(f.db, f.buyerId, reviewId, decision, true), /permission/);
  await saveReviewAction(f.db, 'reviewer', reviewId, decision, true);
  assert.equal((await publicPage()).reviews[0].body, 'The handle is small.');
  assert.equal((await state())!.count, 1);
  const second = {...edit, previous: (await own())!.previous, requestId: crypto.randomUUID()};
  assert.equal((await call(reviewId, f.buyerId, second)).status, 409);
  await change('reviewEdits', 'on');
  assert.equal((await call(reviewId, f.buyerId, second)).status, 200);
  const approval = {...decision, publish: true, previous: (await own())!.previous, requestId: crypto.randomUUID()};
  await assert.rejects(saveReviewAction(f.db, 'reviewer', reviewId, {...decision, requestId: crypto.randomUUID()}, true), /changed/);
  f.sqlite.prepare("INSERT INTO user_roles(user_id,role,assigned_at) VALUES(?,'admin',1)").run(f.buyerId);
  await assert.rejects(saveReviewAction(f.db, f.buyerId, reviewId, approval, true), /unavailable/);
  f.sqlite.prepare("UPDATE user_roles SET role='super_admin' WHERE user_id=? AND role='admin'").run(f.buyerId);
  await assert.rejects(saveReviewAction(f.db, f.buyerId, reviewId, vote), /unavailable/);
  await saveReviewAction(f.db, f.buyerId, reviewId, approval, true);
  await saveReviewAction(f.db, f.buyerId, reviewId, approval, true);
  assert.equal((await listReviewsForModeration(f.db, 10, 'edits')).length, 0);
  assert.equal((await own())?.action, 'review.edit_accepted');
  assert.equal((await publicPage()).reviews[0].body, edit.body);
  assert.deepEqual((await publicPage()).rating, {count: 1, average: 3});
  assert.equal((await state())!.count, 0);
  assert.equal((await call(reviewId, voter, {...vote, requestId: crypto.randomUUID()})).status, 409);
  assert.equal((await getReviewPhotoAccess(f.db, 'fixture-one'))?.isPublic, true);
  await moderate('hide');
  assert.equal((await getReviewPhotoAccess(f.db, 'fixture-one'))?.isPublic, false);
  assert.equal(await gallery(), null);
  assert.equal(await state(), undefined);
  assert.equal((await publicPage()).rating.count, 0);
});
