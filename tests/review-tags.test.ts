import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewTags } from '../components/commerce/review-tags';
import { parseReviewTags, submittedReviewTags } from '../lib/reviews/tags';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { createProductReview, moderateProductReview } from '../lib/db/repositories/customers';
import { getReviewExtras } from '../lib/db/repositories/review-extras';
import { saveFormDraft, publishFormDraft } from '../lib/db/repositories/form-catalog';
import { deliveredLiveFinancialFixture } from './helpers/live-financial-lifecycle-fixture';

void test('review tags accept at most one choice per pair and never display unrecognized values', () => {
  assert.deepEqual(parseReviewTags(['size_different', 'as_shown', 'needs_work']), ['as_shown', 'needs_work', 'size_different']);
  for (const invalid of ['well_made', null, {}, ['well_made', 'well_made'], ['looks_different', 'as_shown'], ['unrecognized']])
    assert.equal(parseReviewTags(invalid), null);
  for (const snapshot of [null, '{', '{"rating":4}', '{"reviewTags":["PRIVATE"]}'])
    assert.deepEqual(submittedReviewTags(snapshot), []);
});

void test('verified review tags follow the customer, receipt, moderation and pause without touching title or body', async t => {
  const f = await deliveredLiveFinancialFixture();
  t.after(() => { globalThis.publicCheckoutActor = null; f.dispose(); });
  globalThis.publicCheckoutDb = f.db;
  globalThis.publicCheckoutActor = { userId: f.buyerId, authSubject: f.buyerId, email: f.buyerId + '@local.hastabazaar.test' };
  const config = {
    formId: 'account.review', actorId: 'reviewer', actorRole: 'super_admin' as const, expectedPublishedVersion: 0,
    reason: 'Submit tags with an isolated verified purchase.', now: Date.now(),
  };
  const draft = await saveFormDraft(f.db, {
    ...config, config: { formId: config.formId, fields: [] }, requestId: 'test-tag-draft',
  });
  const form = await publishFormDraft(f.db, {
    ...config, draftId: draft.id, expectedDraftRevision: draft.revision, requestId: 'test-tag-publish',
  });
  const { POST } = await import('../app/api/products/[id]/reviews/route');
  const submit = (reviewTags: unknown, rating: unknown = 3) => POST(
    new Request('https://public-checkout.test/api/products/' + f.productId + '/reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hastabazaar-actor': f.buyerId },
      body: JSON.stringify({ orderItemId: f.orderItemId, rating, reviewTags,
        formVersion: form.version, customAnswers: [], idempotencyKey: 'verified-buyer-tags' }),
    }), { params: Promise.resolve({ id: f.productId }) });
  const options = {
    userId: f.buyerId, productId: f.productId, orderItemId: f.orderItemId,
    title: '', body: '', rating: 3, now: Date.now(), requestId: 'review-tag-direct', reviewTags: ['well_made'] as const,
  };
  const change = async (mode: 'on' | 'paused') => {
    const { setting } = await readControl(f.db, 'reviewTags');
    await saveControl(f.db, 'reviewer', { key: 'reviewTags', revision: setting.revision, currentStart: null,
      starts: null, reason: 'Test the tags control', rule: { mode, shops: [], checks: [] } });
  };
  for (const rating of [true, [3], '3.0']) {
    const result = await submit([], rating);
    assert.equal(result.status, 400);
    assert.match(await result.text(), /Choose a rating/);
  }
  assert.equal((await submit(['well_made', 'needs_work'])).status, 400);
  assert.equal((await submit(['invalid'])).status, 400);
  await change('paused');
  assert.equal((await submit(['well_made'])).status, 409);
  await assert.rejects(createProductReview(f.db, options), /tags are paused/);
  await change('on');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM product_reviews').get()!.n, 0);
  const first = await submit(['well_made', 'looks_different']);
  assert.equal(first.status, 201, await first.clone().text());
  const { id } = await first.json() as { id: string };
  const row = f.sqlite.prepare('SELECT title, body, status FROM product_reviews WHERE id=?').get(id)!;
  assert.deepEqual([row.title, row.body, row.status], [null, '', 'pending']);
  const tags = async (privateAccess = false) => (await getReviewExtras(f.db, [id], privateAccess)).tags.get(id);
  assert.equal(await tags(), undefined);
  assert.deepEqual(await tags(true), ['looks_different', 'well_made']);
  await change('paused');
  assert.deepEqual(await (await submit(['looks_different', 'well_made'])).json(), { id });
  assert.equal((await submit(['looks_different'])).status, 409);
  assert.equal((await submit([])).status, 409);
  const moderate = (action: 'publish' | 'hide') => moderateProductReview(f.db, {
    reviewId: id, actorId: 'reviewer', action, requestId: crypto.randomUUID(),
    note: 'Apply the moderation decision to the entire review.', now: Date.now(),
  });
  await moderate('publish');
  const publicTags = await tags();
  assert.deepEqual(publicTags, ['looks_different', 'well_made']);
  const publicMarkup = renderToStaticMarkup(createElement(ReviewTags, { tags: publicTags }));
  assert.match(publicMarkup, /Looks different/);
  assert.match(publicMarkup, /Well made/);
  assert.doesNotMatch(publicMarkup, /requestDigest|customerId|PRIVATE/);
  await moderate('hide');
  assert.equal(await tags(), undefined);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM product_reviews').get()!.n, 1);
});

void test('a setting change during submission rolls back tags and leaves the buyer free to rate without them', async t => {
  const f = await deliveredLiveFinancialFixture();
  t.after(() => f.dispose());
  const input = {
    userId: f.buyerId, productId: f.productId, orderItemId: f.orderItemId,
    rating: 2, title: 'Original title', body: 'Original note', now: Date.now(), requestId: crypto.randomUUID(),
  };
  const raced = Object.create(f.db) as D1Database;
  raced.batch = async <T>(statements: D1PreparedStatement[]) => {
    await saveControl(f.db, 'reviewer', {
      key: 'reviewTags', revision: null, currentStart: null, starts: null,
      reason: 'Pause before review commit', rule: { mode: 'paused', shops: [], checks: [] },
    });
    return f.db.batch<T>(statements);
  };
  await assert.rejects(createProductReview(raced, { ...input, reviewTags: ['size_different'] }), /tags are paused/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM product_reviews').get()!.n, 0);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM audit_logs WHERE request_id=?').get(input.requestId)!.n, 0);
  raced.batch = async <T>(statements: D1PreparedStatement[]) => {
    await saveControl(f.db, 'reviewer', {
      key: 'reviews', revision: null, currentStart: null, starts: null,
      reason: 'Pause all new reviews before commit', rule: { mode: 'paused', shops: [], checks: [] },
    });
    return f.db.batch<T>(statements);
  };
  await assert.rejects(createProductReview(raced, input), /New reviews are paused/);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM product_reviews').get()!.n, 0);
  const { setting } = await readControl(f.db, 'reviews');
  await saveControl(f.db, 'reviewer', {
    key: 'reviews', revision: setting.revision, currentStart: null, starts: null,
    reason: 'Accept ratings again', rule: { mode: 'on', shops: [], checks: [] },
  });
  const id = await createProductReview(f.db, input);
  assert.equal(await createProductReview(f.db, input), id);
  for (const change of [{rating: 5}, {body: 'Different words'}, {orderItemId: 'another-item'}])
    await assert.rejects(createProductReview(f.db, {...input, ...change}), /different review values/);
  assert.equal((await getReviewExtras(f.db, [id], true)).tags.size, 0);
  const row = f.sqlite.prepare('SELECT title, body, rating FROM product_reviews WHERE id=?').get(id)!;
  assert.deepEqual([row.title, row.body, row.rating], [input.title, input.body, input.rating]);
});
