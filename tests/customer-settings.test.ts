import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readControl } from '../lib/control-centre/access';
import {
  initialRule,
  parseRule,
  type Feature,
  type Rule,
} from '../lib/control-centre/features';
import { saveControl } from '../lib/control-centre/management';
import { getReviewExtras } from '../lib/db/repositories/review-extras';
import {
  createProductReview,
  moderateProductReview,
  publishedReviewPage,
} from '../lib/db/repositories/customers';
import { saveReviewAction } from '../lib/reviews/actions';
import { tagConfirmation, type ReviewSettings } from '../lib/reviews/options';
import {
  ownReviewTools,
  pendingReviewEdits,
  reminderOptions,
  reviewFormOptions,
} from '../lib/reviews/tools';
import {
  readCustomerOrderPage,
  ordersPerPage,
} from '../lib/orders/customer-order-list';
import { deliveredLiveFinancialFixture } from './helpers/live-financial-lifecycle-fixture';
import { ReviewTags } from '../components/commerce/review-tags';

async function change(
  db: D1Database,
  key: Feature,
  patch: ReviewSettings & Partial<Rule>,
  starts: number | null = null,
) {
  const { setting } = await readControl(db, key);
  await saveControl(db, 'reviewer', {
    key,
    rule: { ...setting.rule, ...patch },
    starts,
    revision: setting.revision,
    currentStart: setting.planned?.at ?? null,
    reason: 'Check buyer settings with a temporary order.',
  });
}

void test('review prompts and both sides of each pair are validated before saving', () => {
  const tags = initialRule('reviewTags'),
    prompts = initialRule('reviews');
  for (const snoozeDays of [0, 1.25, '3', 91, null]) {
    assert.throws(() =>
      parseRule('reviewReminders', {
        ...initialRule('reviewReminders'),
        snoozeDays,
      }),
    );
  }
  assert.throws(() => parseRule('reviews', { ...prompts, snoozeDays: 2 }));
  assert.throws(() =>
    parseRule('reviews', {
      ...prompts,
      reviewWords: { ...prompts.reviewWords, rating: { en: 'Rate', ne: '  ' } },
    }),
  );
  const [a, b, c] = tags.tagChoices!;
  for (const tagChoices of [
    [a, a, c],
    [a, b],
    [{ ...a, first: a.second }, b, c],
    [{ ...a, enabled: 1 }, b, c],
    [{ ...a, first: { en: '<', ne: 'क' } }, b, c],
  ]) {
    assert.throws(() => parseRule('reviewTags', { ...tags, tagChoices }));
  }
  assert.deepEqual(
    parseRule('reviewReminders', { mode: 'on', shops: [], checks: [] }),
    initialRule('reviewReminders'),
  );
});

void test('new reviews use the active prompts, keep exact public tag translations, and moderate star changes without breaking original retries', async (t) => {
  const f = await deliveredLiveFinancialFixture();
  t.after(() => f.dispose());
  const words = initialRule('reviews').reviewWords!;
  words.rating = { en: 'Rate this item', ne: 'सामानको मूल्याङ्कन गर्नुहोस्' };
  await change(f.db, 'reviews', { reviewWords: words });
  const [a, b, c] = initialRule('reviewTags').tagChoices!;
  const tagChoices = [
    { ...b, first: { en: 'Good finish', ne: 'राम्रो बनावट' } },
    a,
    { ...c, enabled: false },
  ];
  await change(f.db, 'reviewTags', { tagChoices });
  const opts = await reviewFormOptions(f.db);
  assert.deepEqual(opts.reviewWords, words);
  assert.deepEqual(opts.tagChoices, tagChoices);
  const payload = {
    userId: f.buyerId,
    orderItemId: f.orderItemId,
    productId: f.productId,
    requestId: crypto.randomUUID(),
    now: Date.now(),
    title: '',
    body: '',
    rating: 3,
    reviewTags: ['looks_different', 'well_made'] as const,
  };
  await assert.rejects(createProductReview(f.db, payload), /phrases changed/);
  await assert.rejects(
    createProductReview(f.db, { ...payload, reviewTags: ['size_as_shown'] }),
    /phrases changed/,
  );
  const command = {
    ...payload,
    tagConfirmation: tagConfirmation(payload.reviewTags, opts.tagChoices),
  };
  const id = await createProductReview(f.db, command);
  const get = async (privateView = false) =>
    (await getReviewExtras(f.db, [id], privateView)).tagWords.get(id);
  assert.equal(await get(), undefined);
  const expectedTags = {
    well_made: tagChoices[0].first,
    looks_different: a.second,
  };
  assert.deepEqual(await get(true), expectedTags);
  await change(f.db, 'reviewTags', { mode: 'paused', tagChoices: [a, b, c] });
  await moderateProductReview(f.db, {
    reviewId: id,
    actorId: 'reviewer',
    action: 'publish',
    note: 'Approve this verified item.',
    requestId: crypto.randomUUID(),
    now: Date.now(),
  });
  const html = renderToStaticMarkup(
    createElement(ReviewTags, { tags: payload.reviewTags, words: await get() }),
  );
  assert.match(html, /Good finish.*Looks different/);
  assert.doesNotMatch(html, /राम्रो बनावट/);
  const own = (await ownReviewTools(f.db, f.orderId, f.buyerId)).get(
    f.orderItemId,
  )!.review!;
  const edit = {
    kind: 'edit',
    title: '',
    body: '',
    version: own.version,
    previous: null,
    newRating: 2,
    requestId: crypto.randomUUID(),
  };
  for (const newRating of ['1', 0, 6, 3, true])
    await assert.rejects(
      saveReviewAction(f.db, f.buyerId, id, { ...edit, newRating }),
    );
  await saveReviewAction(f.db, f.buyerId, id, edit);
  const page = async () =>
    (await publishedReviewPage(f.db, f.productId)).rating;
  assert.deepEqual(await page(), { count: 1, average: 3 });
  const pending = (await pendingReviewEdits(f.db, [id])).get(id)!;
  assert.equal(pending.newRating, 2);
  await change(f.db, 'reviewEdits', { mode: 'paused' });
  await saveReviewAction(
    f.db,
    'reviewer',
    id,
    {
      kind: 'decision',
      requestId: crypto.randomUUID(),
      previous: pending.proposal,
      publish: true,
      reason: 'Approve the revised stars.',
    },
    true,
  );
  assert.deepEqual(await page(), { count: 1, average: 2 });
  assert.equal(await createProductReview(f.db, command), id);
  assert.deepEqual(await get(), expectedTags);
});

void test('a reminder uses its saved date across new schedules, retries, and a pause', async (t) => {
  const f = await deliveredLiveFinancialFixture();
  t.after(() => f.dispose());
  const prompt = {
    kind: 'reminder',
    choice: 'later',
    previous: null,
    requestId: crypto.randomUUID(),
  };
  const send = (data: object) =>
    saveReviewAction(f.db, f.buyerId, f.orderId, { ...prompt, ...data });
  await change(f.db, 'reviewReminders', { snoozeDays: 4 });
  await assert.rejects(send({}), /changed/);
  await assert.rejects(send({ days: 3 }), /changed/);
  await send({ days: 4 });
  const saved = Number(
    f.sqlite
      .prepare(
        "SELECT created_at AS t FROM audit_logs WHERE action='review.remind_later'",
      )
      .get()!.t,
  );
  const at = (now: number) => reminderOptions(f.db, f.buyerId, now);
  const start = Date.now() + 60000;
  await change(f.db, 'reviewReminders', { snoozeDays: 1 }, start);
  assert.equal((await at(start - 1)).days, 4);
  assert.equal((await at(start)).days, 1);
  assert.equal((await at(saved + 4 * 86400000 - 1)).previous.size, 0);
  assert.equal((await at(saved + 4 * 86400000)).previous.size, 1);
  await change(f.db, 'reviewReminders', { mode: 'paused' });
  await send({ days: 4 });
  assert.equal((await at(saved + 4 * 86400000)).previous.size, 0);
});

void test('orders older than 100 are searchable, paginated after filters and isolated by account', async (t) => {
  const f = await deliveredLiveFinancialFixture();
  t.after(() => f.dispose());
  const viewer = { id: f.buyerId, authSubject: f.buyerId };
  const add = f.sqlite
    .prepare(`INSERT INTO orders(id,order_number,customer_id,customer_email,customer_phone,status,locale,
    policy_version,shipping_address_json,item_subtotal_paisa,delivery_charge_paisa,grand_total_paisa,payment_mode,payment_status,created_at,updated_at)
    VALUES(?,?,?,'buyer@local.hastabazaar.test','9811111111','delivered','en-NP','fixture','{}',10000,500,10500,'cod','paid',?,?)`);
  const now = Date.now() + 86400000;
  for (let i = 0; i < 105; i++)
    add.run('older-' + i, 'HISTORY-' + i, f.buyerId, now, now);
  const orders = (q: string, page: string) =>
    readCustomerOrderPage(f.db, viewer, 'delivered', q, page);
  const first = await orders('', '1');
  assert.equal(first.orders.length, ordersPerPage);
  assert.equal(first.counts.get('delivered'), 106);
  assert.equal(first.pages, 6);
  const last = await orders('', '6');
  assert.equal(last.orders.length, 6);
  assert.equal(last.orders.at(-1)?.id, f.orderId);
  const byNumber = await orders(f.order.orderNumber.toLowerCase(), '99');
  assert.equal(byNumber.current, 1);
  assert.deepEqual(
    byNumber.orders.map((order) => order.id),
    [f.orderId],
  );
  const item = byNumber.orders[0].parcels[0];
  for (const text of [item.items[0].name, item.sellerName])
    assert.equal((await orders(text, '0')).orders[0]?.id, f.orderId);
  assert.equal(
    (
      await readCustomerOrderPage(
        f.db,
        { ...viewer, authSubject: 'someone-else' },
        'delivered',
        '',
      )
    ).total,
    0,
  );
  const { CustomerOrderList } = await import(
    '../components/account/order-list'
  );
  const page = await orders('history', '2');
  const html = renderToStaticMarkup(
    createElement(CustomerOrderList, {
      history: page,
      tab: 'delivered',
      query: 'history',
      orders: page.orders,
    }),
  );
  assert.match(html, /page=1&amp;q=history/);
  assert.match(html, /page=3&amp;q=history/);
  assert.match(html, /Page 2 of 6/);
});
