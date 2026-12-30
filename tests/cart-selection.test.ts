import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { splitAddressChoices, splitReference } from '../lib/cart/split-checkout';
import { listCustomerAddresses, saveCustomerAddress } from '../lib/db/repositories/customers';
import { cartSelection, checkoutPath, parseCartSelection, SPLIT_CHECKOUT_HEADER } from '../lib/cart/checkout-scope';
import { addOfferCartLine } from '../lib/cart/offer-cart';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { readCheckoutPaymentCapabilities } from '../lib/checkout/payment-capabilities';
import { getCart } from '../lib/db/repositories/cart';
import { ncmRateFixture } from './helpers/ncm-rate-fixture';
import { publicCheckoutFixture } from './helpers/public-checkout-fixture';
import { emulateDemoQuotes, ncmDemoCheckoutFixture } from './helpers/ncm-demo-checkout-fixture';
import { safeSignInReturnPath } from '../lib/auth/sign-in-destination';

const origin = 'https://public-checkout.test';
const pause = {
  key: 'cartSelection', revision: null, currentStart: null, reason: 'Testing a checkout pause', starts: null,
  rule: { mode: 'paused', shops: [], checks: [] },
};

void test('pausing new orders closes checkout quotes and payment choices but keeps the full cart', async t => {
  const f = await ncmRateFixture(t);
  const quote = await import('../app/api/checkout/ncm-quote/route');
  const cart = await import('../app/api/cart/route');
  const checkout = await import('../app/api/checkout/route');
  const selected = f.cart.items[0].id;
  const preview = (selection?: string) => quote.POST(new Request(
    checkoutPath(f.preview().url, undefined, selection), f.preview(),
  ));
  assert.equal((await preview(selected)).status, 200);
  const calls = [...f.requests];
  await saveControl(f.db, 'reviewer', { ...pause, key: 'orders' });
  for (const selection of [undefined, selected]) {
    const response = await preview(selection);
    assert.equal(response.status, 409);
    assert.match(await response.text(), /paused/);
    const methods = await readCheckoutPaymentCapabilities(f.db, { cartHash: f.cartHash, selection, customerId: 'customer' });
    assert.equal(methods.cod || methods.manual_bank || Boolean(methods.fonepay), false);
  }
  assert.equal((await checkout.POST(f.request(f.body))).status, 503);
  assert.deepEqual(f.requests, calls);
  const saved = await cart.GET(new Request(origin + '/api/cart', { headers: f.request().headers }));
  assert.equal(cartSelection((await saved.json() as typeof f.cart).items), cartSelection(f.body.reviewedQuote.lines));
});

void test('a new-order pause late in checkout rolls back payment, stock and cart writes', async t => {
  const f = await ncmDemoCheckoutFixture(t);
  const requests = emulateDemoQuotes(branch => branch === 'POKHARA' ? '170.00' : '210.00');
  const checkout = await import('../app/api/checkout/route');
  const quote = await import('../app/api/checkout/ncm-demo-quote/route');
  const before = f.sqlite.prepare('SELECT count(*) n FROM orders').get()!.n;
  const beforeCart = await getCart(f.db, f.cartHash);
  f.sqlite.exec(`CREATE TRIGGER pause_late AFTER INSERT ON payments BEGIN
    INSERT INTO marketplace_settings(key,value,updated_by,updated_at)
    VALUES ('control:orders','{"revision":"race","rule":{"mode":"paused","shops":[],"checks":[]},"planned":null}','reviewer',1);
  END`);
  const response = await checkout.POST(f.request(f.body));
  assert.equal(response.status, 409, await response.clone().text());
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM orders').get()!.n, before);
  assert.equal(f.sqlite.prepare('SELECT count(*) n FROM payments WHERE idempotency_key=?').get(f.body.idempotencyKey)!.n, 0);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()!.reserved, 0);
  assert.deepEqual(await getCart(f.db, f.cartHash), beforeCart);
  const calls = [...requests];
  await saveControl(f.db, 'reviewer', { ...pause, key: 'orders' });
  const stale = await quote.POST(f.quoteRequest());
  assert.equal(stale.status, 409);
  assert.match(await stale.text(), /paused/);
  assert.deepEqual(requests, calls);
});

for (const guided of [false, true]) void test((guided ? 'address-specific ' : '') +
  'manual transfer creates one instruction for the chosen item and leaves the other option saved', async t => {
  const f = await publicCheckoutFixture({ bank: true });
  t.after(() => { globalThis.publicCheckoutActor = null; f.dispose(); });
  globalThis.publicCheckoutDb = f.db;
  globalThis.publicCheckoutActor = { userId: 'customer', authSubject: 'customer', email: f.body.customerEmail };
  const medium = f.cart.items[0];
  await addOfferCartLine(f.db, f.cartHash, {
    productId: medium.productId, offerId: 'large', versionId: medium.offerVersionId!,
    publicVersionId: medium.publicVersionId!, pricePaisa: 100000, quantity: 1, requestId: crypto.randomUUID(),
  }, Date.now());
  const { POST } = await import('../app/api/checkout/route');
  const selectedAddressId = guided ? await saveCustomerAddress(f.db, {
    userId: 'customer', input: { ...f.body.address, isDefault: true, label: 'Home' },
    now: Date.now(), requestId: crypto.randomUUID(),
  }) : undefined;
  const [choice] = await splitAddressChoices('customer', await listCustomerAddresses(f.db, 'customer'));
  const split = guided ? await splitReference(choice.reference, medium.id) : undefined;
  const place = () => {
    const request = f.request({ ...f.body, selectedAddressId });
    if (split) request.headers.set(SPLIT_CHECKOUT_HEADER, split);
    return POST(new Request(checkoutPath(request.url, undefined, medium.id, split), request));
  };
  const response = await place();
  assert.equal(response.status, 201, await response.clone().text());
  const order = await response.json() as { grandTotalPaisa: number; orderNumber: string };
  assert.equal(order.grandTotalPaisa, f.body.reviewedQuote.payablePaisa);
  if (guided) await saveControl(f.db, 'reviewer', { ...pause, key: 'splitCheckout' });
  assert.deepEqual(await (await place()).json(), order);
  assert.equal(f.sqlite.prepare(`SELECT COUNT(*) AS n FROM company_payment_instructions i
    JOIN orders o ON o.id=i.order_id WHERE o.order_number=?`).get(order.orderNumber)!.n, 1);
  assert.deepEqual((await getCart(f.db, f.cartHash)).items.map(item => item.offerId), ['large']);
});

void test('the scope stays intact through sign-in and rejects mixed, malformed or duplicate item choices', async t => {
  const f = await ncmDemoCheckoutFixture(t);
  const { GET, POST, PATCH, DELETE } = await import('../app/api/cart/route');
  const order = await import('../app/api/checkout/route');
  const id = f.cart.items[0].id;
  const max = Array.from({ length: 20 }, () => ({ id: crypto.randomUUID() }));
  const path = checkoutPath('/checkout', undefined, cartSelection(max));
  assert.equal(safeSignInReturnPath(path), path);
  assert.equal(parseCartSelection(cartSelection(max)), cartSelection(max));
  assert.equal(parseCartSelection(cartSelection([...max, { id }])), null);
  assert.equal(parseCartSelection([id]), null);
  const headers = f.request().headers;
  for (const query of ['?items=', '?items=x,x', '?items=a&items=b', '?items=bad!', '?items=' + id + '&buyNow=' + crypto.randomUUID()]) {
    assert.equal((await GET(new Request(origin + '/api/cart' + query, { headers }))).status, 409);
    assert.equal((await order.POST(new Request(origin + '/api/checkout' + query, {
      method: 'POST', headers, body: JSON.stringify(f.body),
    }))).status, 409);
  }
  for (const [method, handler] of Object.entries({ POST, PATCH, DELETE })) {
    assert.equal((await handler(new Request(origin + '/api/cart?items=' + id, {
      method, headers, body: JSON.stringify({ itemId: id }),
    }))).status, 400);
  }
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
});

void test('two selected shops share one order while a third line stays saved, including on a lost response or later pause', async t => {
  const f = await ncmRateFixture(t);
  const api = await import('../app/api/checkout/route');
  const preview = await import('../app/api/checkout/ncm-quote/route');
  const cart = await import('../app/api/cart/route');
  const medium = f.cart.items[0];
  await addOfferCartLine(f.db, f.cartHash, {
    productId: medium.productId, offerId: 'large', versionId: medium.offerVersionId!,
    publicVersionId: medium.publicVersionId!, pricePaisa: 100000, quantity: 1, requestId: crypto.randomUUID(),
  }, Date.now());
  const selection = cartSelection(f.body.reviewedQuote.lines);
  const request = (path: string, value?: unknown, ids = selection) =>
    new Request(origin + checkoutPath(path, undefined, ids), {
      headers: f.request().headers, ...(value ? { method: 'POST', body: JSON.stringify(value) } : {}),
    });
  const place = (value = f.body, ids = selection) => api.POST(request('/api/checkout', value, ids));
  const saved = await getCart(f.db, f.cartHash);
  const later = saved.items.find(row => row.offerId === 'large');
  assert.ok(later);
  assert.equal(saved.items.length, 3);
  const view = await (await cart.GET(request('/api/cart'))).json() as typeof saved;
  assert.equal(view.itemSubtotalPaisa, 100000);
  assert.equal(view.itemCount, 2);
  assert.deepEqual(view.items.map(row => row.id), saved.items.filter(row => row.id !== later.id).map(row => row.id));
  const quotes = await preview.POST(request('/api/checkout/ncm-quote', f.body.address));
  assert.equal(quotes.status, 200, await quotes.clone().text());
  assert.equal((await quotes.json() as { deliveryPaisa: number }).deliveryPaisa, 38000);
  assert.equal((await place(f.body, medium.id)).status, 409);
  assert.equal((await place(f.body, later.id)).status, 409);
  const [first, retry] = await Promise.all([place(), place()]);
  const result = await first.json() as { grandTotalPaisa: number };
  assert.equal(first.status, 201, JSON.stringify(result));
  assert.equal(result.grandTotalPaisa, 138000);
  assert.deepEqual(await retry.json(), result);
  assert.deepEqual((await getCart(f.db, f.cartHash)).items, [later]);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM payments WHERE idempotency_key=?').get(f.body.idempotencyKey)!.n, 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM order_delivery_shipment_allocations').get()!.n, 2);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='large'").get()!.reserved, 0);
  await saveControl(f.db, 'reviewer', pause);
  assert.deepEqual(await (await place()).json(), result);
  assert.equal((await api.POST(f.request(f.body))).status, 409);
  assert.equal((await place({ ...f.body, idempotencyKey: crypto.randomUUID() })).status, 409);
  assert.deepEqual((await getCart(f.db, f.cartHash)).items, [later]);
});

void test('a missing or paused selection never falls back to the whole cart and a change during commit rolls back the order', async t => {
  const f = await ncmDemoCheckoutFixture(t);
  const rates = emulateDemoQuotes(() => '170.00');
  const cart = await import('../app/api/cart/route');
  const checkout = await import('../app/api/checkout/route');
  const preview = await import('../app/api/checkout/ncm-demo-quote/route');
  const selection = f.cart.items[0].id;
  const scope = { cartHash: f.cartHash, customerId: 'customer', selection };
  const read = async (ids = selection, headers = f.request().headers) => {
    const request = new Request(origin + '/api/cart?items=' + ids, { headers });
    return await (await cart.GET(request)).json() as { items: unknown[]; selectionError?: string };
  };
  const quote = () => preview.POST(new Request(f.quoteRequest().url + '?items=' + selection, f.quoteRequest()));
  const body = { ...f.body, reviewedQuote: { ...f.body.reviewedQuote,
    lines: f.body.reviewedQuote.lines.filter(line => line.id === selection),
    deliveryPaisa: 17000, payablePaisa: 97000, ncmDemoQuotes: [f.body.reviewedQuote.ncmDemoQuotes[0]],
  } };
  const place = () => checkout.POST(new Request(f.request().url + '?items=' + selection, f.request(body)));
  const otherCookie = f.request().headers;
  otherCookie.set('cookie', 'hastabazaar_cart=' + crypto.randomUUID());
  assert.deepEqual((await read(selection, otherCookie)).items, []);
  assert.deepEqual((await read(selection + ',missing')).items, []);
  f.sqlite.exec("UPDATE products SET inventory_quantity=0 WHERE id='demo-birgunj-cup'");
  assert.equal((await readCheckoutPaymentCapabilities(f.db, scope)).cod, true);
  assert.equal((await readCheckoutPaymentCapabilities(f.db, { cartHash: f.cartHash })).cod, false);
  assert.equal((await quote()).status, 200);
  assert.deepEqual(rates, ['POKHARA']);
  // Use a fixture-only trigger to change the setting after all initial reads.
  f.sqlite.exec(`CREATE TRIGGER pause_selected AFTER INSERT ON orders BEGIN
    INSERT INTO marketplace_settings(key,value,updated_by,updated_at)
    VALUES ('control:cartSelection','{"revision":"race","rule":{"mode":"paused","shops":[],"checks":[]},"planned":null}','reviewer',1);
  END`);
  const raced = await place();
  assert.equal(raced.status, 409, await raced.text());
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM payments WHERE idempotency_key=?').get(f.body.idempotencyKey)!.n, 0);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()!.reserved, 0);
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
  assert.equal((await readControl(f.db, 'cartSelection')).enabled, true);
  const now = Date.now();
  await saveControl(f.db, 'reviewer', { ...pause, starts: now + 400 });
  assert.equal((await readControl(f.db, 'cartSelection', null, now)).enabled, true);
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.equal((await readControl(f.db, 'cartSelection')).enabled, false);
  assert.match((await read()).selectionError!, /paused/);
  assert.equal((await readCheckoutPaymentCapabilities(f.db, scope)).cod, false);
  assert.equal((await quote()).status, 409);
  assert.equal((await place()).status, 409);
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
});
