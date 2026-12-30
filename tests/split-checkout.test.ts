import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { checkoutPath, SPLIT_CHECKOUT_HEADER } from '../lib/cart/checkout-scope';
import { splitAddressChoices, splitReference } from '../lib/cart/split-checkout';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { readCheckoutPaymentCapabilities } from '../lib/checkout/payment-capabilities';
import { getCart } from '../lib/db/repositories/cart';
import { listCustomerAddresses, saveCustomerAddress } from '../lib/db/repositories/customers';
import { getOrderReceipt } from '../lib/db/repositories/orders';
import { ncmRateFixture } from './helpers/ncm-rate-fixture';

async function setup(t: TestContext) {
  const f = await ncmRateFixture(t);
  const cart = await import('../app/api/cart/route');
  const checkout = await import('../app/api/checkout/route');
  const preview = await import('../app/api/checkout/ncm-quote/route');
  const origin = 'https://public-checkout.test';
  const userId = 'customer';
  const address = { ...f.body.address, label: 'Home', isDefault: true };
  const gift = { ...address, recipientName: 'Fictional gift recipient', phone: '9811111133',
    locality: 'Fictional gift locality', label: 'Family', isDefault: false };
  for (const input of [address, gift])
    await saveCustomerAddress(f.db, { userId, input, requestId: crypto.randomUUID(), now: Date.now() });
  const addresses = await listCustomerAddresses(f.db, userId);
  const choices = await splitAddressChoices(userId, addresses);
  const steps = await Promise.all([address, gift].map(async (destination, index) => {
    const quote = f.body.reviewedQuote.ncmQuotes[index];
    const line = f.body.reviewedQuote.lines.find(item => item.sellerId === quote.sellerId)!;
    const selection = line.id;
    const split = await splitReference(choices[index].reference, selection);
    const body = { ...f.body, deliveryFor: index ? 'other' : 'self', address: destination,
      selectedAddressId: addresses[index].id, idempotencyKey: crypto.randomUUID(),
      reviewedQuote: { ...f.body.reviewedQuote, lines: [line], ncmQuotes: [quote],
        deliveryPaisa: quote.amountPaisa, payablePaisa: line.pricePaisa! * line.quantity + quote.amountPaisa } };
    const request = (path: string, data?: unknown, items = selection, reference = split) => {
      const headers = f.request().headers;
      headers.set(SPLIT_CHECKOUT_HEADER, reference);
      return new Request(origin + checkoutPath(path, undefined, items, reference), {
        headers, ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
      });
    };
    const place = (value = body) => checkout.POST(request('/api/checkout', value));
    const read = async () => await (await cart.GET(request('/api/cart'))).json() as { items: unknown[]; selectionError?: string };
    const rate = (input = destination) => preview.POST(request('/api/checkout/ncm-quote', input));
    const methods = () => readCheckoutPaymentCapabilities(f.db, { cartHash: f.cartHash, selection, split, customerId: userId });
    return { body, place, request, read, rate, methods, selection, split };
  }));
  const pause = async (key: 'splitCheckout' | 'cartSelection' | 'orders', starts: number | null = null) =>
    saveControl(f.db, 'reviewer', { key, revision: null, currentStart: null, reason: 'Check separate delivery orders',
      starts, rule: { mode: 'paused', shops: [], checks: [] } });
  return { ...f, steps, cartRoute: cart, checkout, pause, addresses };
}

void test('separate destinations have their own quotes, receipts, payments and parcels, with exact retries after a pause', async t => {
  const f = await setup(t);
  const numbers = new Set<string>();
  const results = [];
  for (const [index, step] of f.steps.entries()) {
    assert.equal((await step.read()).items.length, 1);
    assert.equal((await step.methods()).cod, true);
    const delivery = await step.rate();
    assert.equal(delivery.status, 200, await delivery.clone().text());
    assert.equal((await delivery.json() as {deliveryPaisa: number}).deliveryPaisa, step.body.reviewedQuote.deliveryPaisa);
    const [reply, retry] = await Promise.all([step.place(), step.place()]);
    assert.equal(reply.status, 201, await reply.clone().text());
    const confirmed = await reply.json() as { orderNumber: string; grandTotalPaisa: number };
    results.push(confirmed);
    assert.deepEqual(await retry.json(), confirmed);
    numbers.add(confirmed.orderNumber);
    assert.equal(confirmed.grandTotalPaisa, index === 0 ? 97000 : 41000);
    const receipt = await getOrderReceipt(f.db, confirmed.orderNumber, null, 'customer');
    assert.ok(receipt);
    assert.equal(receipt.grandTotalPaisa, confirmed.grandTotalPaisa);
    assert.equal(receipt.deliveryChargePaisa, step.body.reviewedQuote.deliveryPaisa);
    assert.equal(receipt.address.locality, step.body.address.locality);
    assert.equal(receipt.address.recipientName, step.body.address.recipientName);
    assert.equal(receipt.sourceAddressId, step.body.selectedAddressId);
    assert.equal(receipt.deliveryFor, step.body.deliveryFor);
    assert.equal(receipt.items.length, 1);
    assert.equal(await getOrderReceipt(f.db, confirmed.orderNumber, null, 'foreign'), null);
    assert.deepEqual((await getCart(f.db, f.cartHash)).items.map(line => line.id), index ? [] : [f.steps[1].selection]);
  }
  assert.equal(numbers.size, 2);
  assert.equal(f.sqlite.prepare('SELECT count(DISTINCT order_id) n FROM order_delivery_shipment_allocations').get()!.n, 2);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM payments WHERE idempotency_key IN (?,?)')
    .get(...f.steps.map(step => step.body.idempotencyKey))!.n, 2);
  assert.equal((await listCustomerAddresses(f.db, 'customer')).length, 2);
  await f.pause('splitCheckout');
  for (const [index, step] of f.steps.entries()) assert.deepEqual(await (await step.place()).json(), results[index]);
});

void test('a stale address, wrong owner, switched items or missing confirmation cannot fall back to normal checkout', async t => {
  const f = await setup(t);
  const [home, other] = f.steps;
  const headers = f.request().headers;
  for (const query of ['?split=' + home.split, '?items=x&split=', '?items=x&split=y',
    '?items=x&split=' + home.split + '&split=' + other.split, '?buyNow=' + crypto.randomUUID() + '&split=' + home.split]) {
    assert.equal((await f.cartRoute.GET(new Request('https://public-checkout.test/api/cart' + query, { headers }))).status, 409);
  }
  const unmarked = home.request('/api/checkout', home.body);
  unmarked.headers.delete(SPLIT_CHECKOUT_HEADER);
  assert.equal((await f.checkout.POST(unmarked)).status, 409);
  assert.equal((await f.checkout.POST(new Request(f.request().url, home.request('/api/checkout', home.body)))).status, 409);
  assert.equal((await f.checkout.POST(home.request('/api/checkout', home.body, other.selection))).status, 409);
  assert.equal((await home.place({ ...home.body, address: other.body.address })).status, 409);
  assert.equal((await home.place({ ...home.body, selectedAddressId: other.body.selectedAddressId })).status, 409);
  assert.equal((await home.rate(other.body.address)).status, 409);
  const actor = globalThis.publicCheckoutActor;
  globalThis.publicCheckoutActor = { userId: 'foreign', authSubject: 'foreign', email: 'foreign@local.hastabazaar.test' };
  assert.deepEqual((await home.read()).items, []);
  globalThis.publicCheckoutActor = null;
  assert.deepEqual((await home.read()).items, []);
  globalThis.publicCheckoutActor = actor;
  await saveCustomerAddress(f.db, { userId: 'customer', addressId: home.body.selectedAddressId,
    input: { ...home.body.address, locality: 'New home' }, requestId: crypto.randomUUID(), now: Date.now() });
  assert.match((await home.read()).selectionError!, /address changed/);
  assert.equal((await home.methods()).cod, false);
  assert.equal((await home.rate()).status, 409);
  assert.equal((await home.place()).status, 409);
  assert.equal((await other.methods()).cod, true);
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
});

void test('a split checkout pause at commit rolls back, a scheduled pause blocks stale quotes, and a normal order stays available', async t => {
  const f = await setup(t);
  const [step] = f.steps;
  f.sqlite.exec(`CREATE TRIGGER pause_split AFTER INSERT ON orders BEGIN
    INSERT INTO marketplace_settings(key,value,updated_by,updated_at)
    VALUES ('control:splitCheckout','{"revision":"race","rule":{"mode":"paused","shops":[],"checks":[]},"planned":null}','reviewer',1);
  END`);
  const raced = await step.place();
  assert.equal(raced.status, 409, await raced.clone().text());
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()!.reserved, 0);
  assert.equal(f.sqlite.prepare("SELECT count(*) n FROM payments WHERE idempotency_key=?").get(step.body.idempotencyKey)!.n, 0);
  const now = Date.now();
  await f.pause('splitCheckout', now + 400);
  assert.equal((await readControl(f.db, 'splitCheckout', null, now)).enabled, true);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.match((await step.read()).selectionError!, /paused/);
  assert.equal((await step.methods()).cod, false);
  assert.equal((await step.rate()).status, 409);
  assert.equal((await step.place()).status, 409);
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
  assert.equal((await readCheckoutPaymentCapabilities(f.db, { cartHash: f.cartHash, selection: step.selection })).cod, true);
});

for (const key of ['cartSelection', 'orders'] as const) void test(key + ' pause also blocks separate address orders', async t => {
  const f = await setup(t);
  const [step] = f.steps;
  await f.pause(key);
  assert.equal((await step.methods()).cod, false);
  assert.equal((await step.rate()).status, 409);
  assert.ok([409, 503].includes((await step.place()).status));
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
});
