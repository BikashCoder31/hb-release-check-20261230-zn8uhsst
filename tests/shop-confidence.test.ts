import assert from 'node:assert/strict';
import test from 'node:test';
import {
  origin,
  owner,
  shopFixture,
  state,
} from './helpers/shop-confidence-fixture';
import { savedCollections, saveCollection } from '../lib/account/collections';
import { readControl } from '../lib/control-centre/access';
import { listBusinessActivity } from '../lib/db/repositories/business-activity';
import { searchSystemRecords } from '../lib/operations/system-records';
import { listWishlist } from '../lib/db/repositories/customers';
import { shopActivity } from '../lib/sellers/shop-activity';
import {
  reportShop,
  reviewShopReport,
  shopReportQueue,
} from '../lib/sellers/shop-reports';

void test('private lists follow saved items and a pause permits only removal, retries or reading', async (t) => {
  const f = await shopFixture();
  t.after(() => f.dispose());
  const { db, productId } = f;
  const [item] = await f.wishlist();
  const body = {
    productId,
    savedAt: item.savedAt,
    revision: null,
    label: 'उपहार',
    requestId: 'first-collection',
  };
  const save = (input: Record<string, unknown>) =>
    saveCollection(db, 'customer', input);
  const list = async () => savedCollections(db, 'customer', await f.wishlist());
  await assert.rejects(saveCollection(db, 'foreign', body));
  await assert.rejects(save({ ...body, label: ' ' }));
  await assert.rejects(save({ ...body, actor: 'customer' }));
  await save(body);
  await save(body);
  await assert.rejects(save({ ...body, label: 'Birthday' }));
  await assert.rejects(
    save({ ...body, requestId: 'other-tab', label: 'Birthday' }),
  );
  const current = await list();
  assert.deepEqual(current.labels, ['उपहार']);
  assert.equal(current.groups.get('उपहार')?.[0].id, productId);
  assert.deepEqual(
    (await savedCollections(db, 'foreign', await listWishlist(db, 'foreign')))
      .labels,
    [],
  );
  const revision = current.revisions.get(productId);
  const move = {
    ...body,
    revision,
    label: 'Birthday',
    requestId: 'second-collection',
  };
  f.setBeforeBatch(() => f.set('buyerCollections', 'paused'));
  await assert.rejects(save(move));
  assert.deepEqual((await list()).labels, ['उपहार']);
  assert.equal((await list()).enabled, false);
  await assert.rejects(save(move), /paused/);
  await save({ ...move, label: null });
  await save(body);
  assert.deepEqual((await list()).labels, []);
  await f.set('buyerCollections', 'on');
  await save({
    ...move,
    revision: (await list()).revisions.get(productId),
    requestId: 'new-group',
  });
  assert.deepEqual((await list()).labels, ['Birthday']);
  await f.heart(false);
  await f.heart(true);
  assert.deepEqual((await list()).labels, []);
  await assert.rejects(save({ ...body, requestId: 'old-heart' }));
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM notification_messages WHERE related_type='saved_collection' AND (channel<>'in_app' OR recipient_user_id<>'customer')",
      )
      .get()?.n,
    0,
  );
});

void test('shop reports recheck scope at commit, preserve open cases and require an independent staff decision', async (t) => {
  const f = await shopFixture();
  t.after(() => f.dispose());
  const { db, sqlite } = f;
  const body = {
    shopId: 'registered',
    reason: 'unsafe',
    requestId: 'first-report',
  };
  const save = () => reportShop(db, 'customer', body);
  const queue = () => shopReportQueue(db, 'reviewer');
  await assert.rejects(
    reportShop(db, 'customer', { ...body, reason: 'unknown' }),
  );
  await assert.rejects(reportShop(db, 'delegate', body));
  await f.set('shopReports', 'selected', ['maker']);
  await assert.rejects(save(), /paused/);
  await f.set('shopReports', 'selected', ['registered']);
  f.setBeforeBatch(() => f.set('shopReports', 'paused'));
  await assert.rejects(save());
  assert.equal((await queue()).rows.length, 0);
  await f.set('shopReports', 'on');
  await save();
  await save();
  await reportShop(db, 'customer', { ...body, requestId: 'second-tab' });
  const list = await queue();
  assert.equal(list.rows.length, 1);
  assert.equal(list.rows[0].reason, 'unsafe');
  assert.doesNotMatch(JSON.stringify(list), /customer|@|actor/i);
  await assert.rejects(shopReportQueue(db, 'delegate'));
  const decision = { reportId: list.rows[0].id, outcome: 'clear' };
  await f.set('shopReports', 'paused');
  await save();
  await assert.rejects(
    reportShop(db, 'customer', {
      ...body,
      reason: 'copied',
      requestId: 'new-report',
    }),
    /paused/,
  );
  await assert.rejects(reviewShopReport(db, 'delegate', decision));
  sqlite.exec(
    "INSERT INTO user_roles(user_id,role,assigned_at) VALUES('registered-owner','admin',1),('customer','admin',1)",
  );
  for (const actor of ['registered-owner', 'customer']) {
    assert.deepEqual((await shopReportQueue(db, actor)).rows, []);
    await assert.rejects(reviewShopReport(db, actor, decision));
  }
  await reviewShopReport(db, 'reviewer', decision);
  await reviewShopReport(db, 'reviewer', decision);
  await assert.rejects(
    reviewShopReport(db, 'reviewer', { ...decision, outcome: 'referred' }),
  );
  assert.equal((await queue()).rows.length, 0);
  assert.equal(
    (await shopReportQueue(db, 'reviewer', true)).rows[0].outcome,
    'clear',
  );
  for (const type of ['shop_report', 'shop_report_review'])
    assert.deepEqual(
      await listBusinessActivity(db, { role: 'super_admin' }, { type }),
      [],
    );
  assert.deepEqual(
    (
      await searchSystemRecords(db, 'reviewer', {
        type: 'action',
        environment: 'test',
        reference: decision.reportId,
      })
    ).records,
    [],
  );
  assert.equal(
    sqlite.prepare("SELECT status FROM orders WHERE id='legacy-order'").get()
      ?.status,
    'placed',
  );
});

void test('activity hides small groups and other shops, honours analytics policy and a Nepal-time cutover', async (t) => {
  const f = await shopFixture();
  t.after(() => f.dispose());
  const { db } = f;
  const now = Date.now();
  assert.equal(await shopActivity(db, owner), null);
  await f.activity(now);
  assert.equal(await shopActivity(db, { ...owner, userId: 'customer' }), null);
  assert.equal(await shopActivity(db, { ...owner, sellerId: 'maker' }), null);
  const report = await shopActivity(db, owner, now);
  assert.deepEqual(report?.shop, { views: 5, sessions: 5 });
  assert.equal(report?.products, null);
  assert.equal((await shopActivity(db, owner, now + 2000))?.products?.views, 5);
  assert.doesNotMatch(
    JSON.stringify(report),
    /token_hash|session_id|customer|registered|products\//,
  );
  await f.set('shopAnalytics', 'selected', ['maker']);
  assert.equal(await shopActivity(db, owner), null);
  await f.set('shopAnalytics', 'on');
  const starts = Date.now() + 60000;
  await f.set('shopAnalytics', 'paused', [], starts);
  assert.equal((await shopActivity(db, owner, starts - 1))?.shop?.views, 5);
  assert.equal(await shopActivity(db, owner, starts), null);
  await f.set('shopAnalytics', 'on');
  assert.equal((await shopActivity(db, owner, starts + 1))?.shop?.views, 5);
});

void test('direct calls reject guests, account drift and cross-site attempts, and paused zoom keeps ordinary product images', async (t) => {
  const f = await shopFixture();
  t.after(() => f.dispose());
  const api = await import('../app/api/account/shop-reports/route');
  const lists = await import('../app/api/account/collections/route');
  const media = await import('../app/api/product-media/[id]/route');
  const post = (id: string, site = origin) =>
    new Request(origin + '/api/account/shop-reports', {
      method: 'POST',
      headers: {
        origin: site,
        'content-type': 'application/json',
        'x-hastabazaar-actor': id,
      },
      body: JSON.stringify({
        shopId: 'registered',
        reason: 'copied',
        requestId: 'route-test',
      }),
    });
  state.actor = null;
  assert.equal((await api.POST(post('customer'))).status, 401);
  state.actor = 'customer';
  for (const action of [api.POST, lists.POST]) {
    assert.equal((await action(post('foreign'))).status, 403);
    assert.equal((await action(post(''))).status, 403);
    assert.equal(
      (await action(post('customer', 'https://elsewhere.test'))).status,
      403,
    );
  }
  const id = (await f.wishlist())[0].primaryMediaId!;
  const photo = (query: string) =>
    media.GET(new Request(origin + '/api/product-media/' + id + query), {
      params: Promise.resolve({ id }),
    });
  assert.equal((await photo('?zoom=1')).status, 200);
  await f.set('mediaZoom', 'selected', ['maker']);
  assert.equal((await photo('?zoom=1')).status, 404);
  assert.equal((await photo('')).status, 200);
  assert.equal((await readControl(f.db, 'mediaZoom', 'maker')).enabled, true);
  await f.set('shopReports', 'paused');
  assert.equal((await api.POST(post('customer'))).status, 409);
  assert.equal(
    (
      await api.GET(
        new Request(origin + '/api/account/shop-reports?shop=registered'),
      )
    ).status,
    404,
  );
});
