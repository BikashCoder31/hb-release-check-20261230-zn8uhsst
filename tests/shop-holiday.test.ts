import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers/public-checkout-runtime';
import { publicCheckoutFixture } from './helpers/public-checkout-fixture';
import { expiredManualOrderFixture } from './helpers/manual-payment-replacement-fixture';
import { placeManualPaymentReplacement } from '../lib/payments/manual-payment-replacement';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { holidayEditor, readShopHolidays, saveShopHoliday, type HolidayState } from '../lib/sellers/holiday-mode';
import { getCart } from '../lib/db/repositories/cart';
import { startBuyNow } from '../lib/cart/buy-now';

const owner = { sellerId: 'registered', userId: 'registered-owner', authSubject: 'registered-owner' };
const pause = { sellerId: owner.sellerId, paused: true, revision: null };
const control = { key: 'holidayMode', revision: null, currentStart: null, starts: null,
  rule: { mode: 'off', shops: [], checks: [] }, reason: 'Pause new breaks' };

void test('only the owner can pause through Seller Studio, and stale changes never undo a later choice', async t => {
  const f = await publicCheckoutFixture();
  t.after(() => { globalThis.publicCheckoutActor = null; f.dispose(); });
  globalThis.publicCheckoutDb = f.db;
  globalThis.publicCheckoutActor = { ...owner, email: 'registered-owner@local.hastabazaar.test' };
  const { PATCH } = await import('../app/api/seller/holiday/route');
  const send = (body: unknown, actor = owner.userId, origin = 'https://public-checkout.test') =>
    PATCH(new Request('https://public-checkout.test/api/seller/holiday', { method: 'PATCH',
      headers: { 'content-type': 'application/json', 'X-Hastabazaar-Actor': actor, origin },
      body: JSON.stringify(body) }));
  assert.equal((await send(pause, 'another')).status, 403);
  assert.equal((await send(pause, owner.userId, 'https://another.test')).status, 403);
  assert.equal((await send({ ...pause, sellerId: 'maker' })).status, 403);
  assert.equal((await send({ ...pause, paused: 'yes' })).status, 400);
  assert.equal((await send({ ...pause, actor: 'reviewer' })).status, 400);
  assert.equal((await holidayEditor(f.db, owner))!.state.paused, false);
  const response = await send(pause);
  assert.equal(response.status, 200, await response.clone().text());
  const { state } = await response.json() as { state: HolidayState };
  assert.deepEqual(await (await send(pause)).json(), { state });
  const shops = await readShopHolidays(f.db, ['maker', owner.sellerId]);
  assert.equal(shops.states.get('maker')?.paused, false);
  assert.equal(shops.states.get(owner.sellerId)?.paused, true);
  await saveControl(f.db, 'reviewer', control);
  const resume = { ...pause, paused: false, revision: state.revision };
  const reopened = await send(resume);
  assert.equal(reopened.status, 200);
  const revision = (await reopened.json() as { state: HolidayState }).state.revision;
  assert.equal((await send(pause)).status, 409);
  assert.equal((await send({ ...pause, revision })).status, 403);
  assert.equal((await holidayEditor(f.db, owner))?.canPause, false);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM audit_logs WHERE action='seller.holiday.changed' AND actor_id=?").get(owner.userId)!.n, 2);
  globalThis.publicCheckoutActor = null;
  assert.equal((await send(pause)).status, 401);
});

void test('shop restrictions, a scheduled stop and commit-time account checks apply to new breaks', async t => {
  const f = await publicCheckoutFixture();
  t.after(f.dispose);
  const now = Date.now(), starts = now + 120000;
  await saveControl(f.db, 'reviewer', { ...control, rule: { ...control.rule, mode: 'selected', shops: ['maker'] } });
  await assert.rejects(saveShopHoliday(f.db, owner, pause), /turned off/);
  const revision = (await readControl(f.db, 'holidayMode')).setting.revision;
  await saveControl(f.db, 'reviewer', { ...control, revision, rule: { ...control.rule, mode: 'selected', shops: [owner.sellerId] } });
  await saveControl(f.db, 'reviewer', { ...control, starts, revision: (await readControl(f.db, 'holidayMode')).setting.revision });
  assert.equal((await holidayEditor(f.db, owner))!.canPause, true);
  await assert.rejects(saveShopHoliday(f.db, owner, pause, starts), /turned off/);
  const stale = Object.create(f.db) as D1Database;
  stale.batch = statements => {
    f.sqlite.exec("UPDATE users SET status='disabled' WHERE id='registered-owner'");
    return f.db.batch(statements);
  };
  await assert.rejects(saveShopHoliday(stale, owner, pause, now), /changed/);
  assert.equal((await readShopHolidays(f.db, [owner.sellerId])).paused, false);
});

void test('holiday protects cart, Buy now, checkout and stock while keeping paid commitments and checkout retries', async t => {
  const f = await publicCheckoutFixture();
  globalThis.publicCheckoutDb = f.db;
  globalThis.publicCheckoutActor = { userId: 'customer', authSubject: 'customer', email: f.body.customerEmail };
  t.after(() => { globalThis.publicCheckoutActor = null; f.dispose(); });
  const checkout = await import('../app/api/checkout/route');
  const before = await readShopHolidays(f.db, [owner.sellerId]);
  const state = await saveShopHoliday(f.db, owner, pause);
  await assert.rejects(f.db.batch(before.guards()), /constraint/i);
  const cart = await getCart(f.db, f.cartHash);
  assert.equal(cart.hasUnavailableItems, true);
  assert.match(cart.items[0].unavailableReason!, /break/);
  assert.equal(cart.itemCount, f.cart.itemCount);
  await assert.rejects(startBuyNow(f.db, 'buy-' + 'a'.repeat(64), { productId: f.productId, pricePaisa: 80000, quantity: 1 }, Date.now()), /break/);
  const rejected = await checkout.POST(f.request());
  assert.equal(rejected.status, 409, await rejected.clone().text());
  assert.match(await rejected.text(), /break/);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()?.reserved, 0);
  const resumed = await saveShopHoliday(f.db, owner, { ...pause, paused: false, revision: state.revision });
  assert.deepEqual(await getCart(f.db, f.cartHash), f.cart);
  const placed = await checkout.POST(f.request());
  assert.equal(placed.status, 201, await placed.clone().text());
  await saveShopHoliday(f.db, owner, { ...pause, revision: resumed.revision });
  const replay = await checkout.POST(f.request());
  assert.equal(replay.status, 201, await replay.clone().text());
  assert.deepEqual(await replay.json(), await placed.json());
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()?.reserved, 1);
});

void test('a break that starts while checkout is being written rolls back stock, payment and the order', async t => {
  const f = await publicCheckoutFixture();
  t.after(() => { globalThis.publicCheckoutActor = null; f.dispose(); });
  const stale = Object.create(f.db) as D1Database;
  let placing = false, intervened = false;
  stale.prepare = sql => {
    if (/INSERT INTO orders\s*\(/i.test(sql)) placing = true;
    return f.db.prepare(sql);
  };
  stale.batch = async statements => {
    if (placing && !intervened) {
      intervened = true;
      await saveShopHoliday(f.db, owner, pause);
    }
    return f.db.batch(statements);
  };
  globalThis.publicCheckoutDb = stale;
  globalThis.publicCheckoutActor = { userId: 'customer', authSubject: 'customer', email: f.body.customerEmail };
  const { POST } = await import('../app/api/checkout/route');
  const response = await POST(f.request());
  assert.equal(intervened, true);
  assert.equal(response.status, 409, await response.clone().text());
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM payments WHERE idempotency_key=?').get(f.body.idempotencyKey)?.n, 0);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()?.reserved, 0);
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 1);
});

void test('an existing verified bank credit can still be resolved once while a shop is away', async t => {
  const f = await expiredManualOrderFixture();
  t.after(f.dispose);
  await saveShopHoliday(f.db, owner, pause);
  const receipt = await f.verifiedReceipt();
  const resolve = () => placeManualPaymentReplacement(f.db, f.context, f.input(receipt.id), 'email_and_phone');
  const result = await resolve();
  assert.equal(result.totalPaisa, f.order.grandTotalPaisa);
  assert.deepEqual(await resolve(), result);
  assert.equal((await readShopHolidays(f.db, [owner.sellerId])).paused, true);
});
