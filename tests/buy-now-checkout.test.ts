import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { requireDatabase } from '../lib/db/d1';
import { checkoutFonepay } from '../lib/payments/fonepay-service';
import './helpers/public-checkout-runtime';
import { publicCheckoutFixture } from './helpers/public-checkout-fixture';
import { CART_COOKIE } from '../lib/cart/session';
import { checkoutPath } from '../lib/cart/checkout-scope';
import { safeSignInReturnPath } from '../lib/auth/sign-in-destination';
import { addCartItem, type CartView } from '../lib/db/repositories/cart';
import { createCodOrder, getOrderDocument, getOrderReceipt } from '../lib/db/repositories/orders';
import { addOfferCartLine } from '../lib/cart/offer-cart';
import { getDeliveryEstimate, parseCheckoutInput } from '../lib/checkout/validation';
import { confirmOfferStock, getOfferStock, pauseOfferStock } from '../lib/products/offer-inventory';
import { ReviewedCheckoutChangedError } from '../lib/checkout/reviewed-quote';
import { getProductWorkspace } from '../lib/products/intake-workspace';
import { submitProductPriceRevision } from '../lib/products/price-revision';
import { getProductPublicationReview, reviewProductPublication } from '../lib/products/publication';

type ScopedCart = CartView & { buyNow?: string; inCartQuantity?: number };

function afterPurchase(saved: ScopedCart, offerId: string | undefined, quantity: number) {
  // The saved basket keeps every line. Only the live stock count changes.
  return { ...saved, items: saved.items.map(item => item.offerId !== offerId ? item : {
    ...item, inventoryQuantity: item.inventoryQuantity - quantity,
  }) };
}

async function setup() {
  const f = await publicCheckoutFixture();
  globalThis.publicCheckoutDb = f.db;
  globalThis.publicCheckoutActor = null;
  const cart = await import('../app/api/cart/route');
  const checkout = await import('../app/api/checkout/route');
  const site = 'https://public-checkout.test';
  const request = (path: string, body?: unknown, token = f.token) => new Request(site + path, {
    headers: { origin: site, cookie: CART_COOKIE + '=' + token, 'content-type': 'application/json' },
    ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}),
  });
  const read = async (reference?: string, token?: string) => {
    const response = await cart.GET(request(checkoutPath('/api/cart', reference), undefined, token));
    assert.equal(response.status, 200);
    return await response.json() as ScopedCart;
  };
  const line = f.cart.items[0];
  const medium = { productId: line.productId, offerId: line.offerId!, pricePaisa: line.pricePaisa!,
    versionId: line.offerVersionId!, publicVersionId: line.publicVersionId!, quantity: 2 };
  const productId = 'buy-now-regular';
  f.sqlite.prepare(`INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,inventory_quantity,
    producer,country_of_origin,materials,status,created_at,updated_at)
    SELECT ?,seller_id,category_id,'fictional-regular','FIX-BUY-NOW','Regular item','A regular fictional item',12550,8,
      'Fictional maker','NP','Clay','published',created_at,updated_at FROM products WHERE id=?`).run(productId, f.productId);
  await addCartItem(f.db, f.cartHash, productId, 3, Date.now());
  const regular = { productId, pricePaisa: 12550, quantity: 2 };
  const review = (view: ScopedCart) => {
    const delivery = getDeliveryEstimate(f.body.address.district, view.items.map(item => item.preparationDays), f.rates, 1)!;
    return { ...f.body, reviewedQuote: { ...f.body.reviewedQuote, deliveryPaisa: delivery.chargePaisa,
      payablePaisa: view.itemSubtotalPaisa + delivery.chargePaisa + f.serviceFee.chargedPaisa,
      lines: view.items.map(item => ({ id: item.id, sellerId: item.sellerId, quantity: item.quantity, pricePaisa: item.pricePaisa,
        ...(item.offerId ? { offerId: item.offerId, offerVersionId: item.offerVersionId, publicVersionId: item.publicVersionId,
          revision: item.revision } : {}) })),
    } };
  };
  return { ...f, read, request, medium, regular, review, cartApi: cart, checkoutApi: checkout,
    signIn() { globalThis.publicCheckoutActor = { userId: 'customer', authSubject: 'customer', email: f.body.customerEmail }; },
    close: () => { globalThis.publicCheckoutActor = null; f.dispose(); },
  };
}

for (const kind of ['medium', 'regular'] as const) {
  void test(`Buy now isolates a ${kind} item through sign-in, concurrent retries and a lost order reply`, async t => {
    const f = await setup();
    t.after(f.close);
    const saved = await f.read();
    const buyNow = crypto.randomUUID();
    const input = { ...f[kind], buyNow, ...(kind === 'medium' ? { requestId: buyNow } : {}) };
    const start = () => f.cartApi.POST(f.request('/api/cart', input));
    const responses = await Promise.all([start(), start()]);
    for (const response of responses) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { buyNow });
      assert.equal(response.headers.get('set-cookie'), null);
    }
    assert.equal((await f.cartApi.POST(f.request('/api/cart', { ...input, quantity: 1 }))).status, 409);
    const path = checkoutPath('/checkout', buyNow);
    assert.equal(safeSignInReturnPath(path), path);
    const anonymous = await f.read(buyNow);
    assert.equal(anonymous.buyNow, buyNow);
    assert.equal(anonymous.items.length, 1);
    assert.equal(anonymous.items[0].productId, input.productId);
    assert.equal(anonymous.itemSubtotalPaisa, input.pricePaisa * input.quantity);
    assert.equal(anonymous.itemCount, 2);
    assert.equal(anonymous.inCartQuantity, kind === 'medium' ? 1 : 3);
    assert.equal((await f.read(buyNow, crypto.randomUUID())).itemCount, 0);
    assert.deepEqual(await f.read(), saved);
    f.signIn();
    assert.deepEqual(await f.read(buyNow), anonymous);
    const body = f.review(anonymous);
    const place = () => f.checkoutApi.POST(f.request(checkoutPath('/api/checkout', buyNow), body));
    const response = await place();
    const order = await response.json() as { orderNumber: string; grandTotalPaisa: number };
    assert.equal(response.status, 201, JSON.stringify(order));
    assert.equal(order.grandTotalPaisa, body.reviewedQuote.payablePaisa);
    assert.deepEqual(await (await place()).json(), order);
    assert.equal((await f.read(buyNow)).items.length, 0);
    assert.equal((await start()).status, 409);
    assert.deepEqual(await f.read(), afterPurchase(saved, anonymous.items[0].offerId, input.quantity));
    const receipt = await getOrderReceipt(f.db, order.orderNumber, null, 'customer');
    assert.ok(receipt);
    assert.equal(receipt.items.length, 1);
    const invoice = await getOrderDocument(f.db, order.orderNumber, receipt.documents[0].id, null, 'customer');
    assert.ok(invoice);
    assert.equal(invoice.snapshot.items.length, 1);
    assert.equal(invoice.snapshot.items[0].unitPricePaisa, input.pricePaisa);
    assert.equal(invoice.snapshot.items[0].quantity, input.quantity);
    if (kind === 'medium') assert.equal(invoice.snapshot.items[0].offerSnapshot?.selection[0].value, 'Medium');
  });
}

void test('stale prices, malformed references and changed stock never divert Buy now into the saved cart', async t => {
  const f = await setup();
  t.after(f.close);
  const buyNow = crypto.randomUUID();
  const start = (value: unknown) => f.cartApi.POST(f.request('/api/cart', value));
  const initial = await f.cartApi.POST(f.request('/api/cart', { ...f.regular, buyNow }, ''));
  assert.equal(initial.status, 202);
  assert.deepEqual(await initial.json(), { confirmCookie: true });
  assert.match(initial.headers.get('set-cookie')!, /HttpOnly/);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM carts WHERE anonymous_token_hash LIKE 'buy-%'").get()!.n, 0);
  for (const input of [{ ...f.medium, requestId: buyNow }, f.regular]) {
    assert.equal((await start({ ...input, buyNow, pricePaisa: 1 })).status, 409);
    assert.equal((await start({ ...input, buyNow, quantity: 11 })).status, 409);
  }
  assert.equal((await start({ ...f.regular, buyNow: '' })).status, 400);
  assert.equal((await start({ ...f.medium, requestId: buyNow, buyNow })).status, 200);
  const otherTab = crypto.randomUUID();
  assert.equal((await start({ ...f.regular, buyNow: otherTab })).status, 200);
  assert.equal((await f.read(otherTab)).items[0].productId, f.regular.productId);
  const before = await f.read(buyNow);
  assert.equal(before.items[0].offerId, 'medium');
  f.signIn();
  const saved = await f.read();
  for (const suffix of ['?buyNow=', '?buyNow=no', '?buyNow=' + buyNow + '&buyNow=' + otherTab]) {
    assert.equal((await f.cartApi.GET(f.request('/api/cart' + suffix))).status, 409);
    assert.equal((await f.checkoutApi.POST(f.request('/api/checkout' + suffix, f.review(saved)))).status, 409);
  }
  const path = checkoutPath('/api/checkout', buyNow);
  assert.equal((await f.checkoutApi.POST(f.request(path, { ...f.body, reviewedQuote: undefined }))).status, 409);
  assert.equal((await f.checkoutApi.POST(f.request(path, f.review(saved)))).status, 409);
  await confirmOfferStock(f.db, { actorId: 'registered-owner', requestId: 'buy-now-lower-stock', expectedRevision: '0', now: Date.now() },
    { offerId: 'medium', available: 1, independentStockConfirmed: true, reason: 'Lower the count before the fictional checkout.' });
  const response = await f.checkoutApi.POST(f.request(checkoutPath('/api/checkout', buyNow), f.review(before)));
  assert.ok([409, 503].includes(response.status));
  assert.equal((await f.read(buyNow)).hasUnavailableItems, true);
  assert.deepEqual((await f.read()).items.map(i => [i.id, i.quantity]), saved.items.map(i => [i.id, i.quantity]));
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()!.reserved, 0);
});

async function publishLowerPrice(f: Awaited<ReturnType<typeof setup>>) {
  const work = await getProductWorkspace(f.db, 'registered-owner', f.attached.id);
  assert.ok(work.case && work.publication);
  const request = await submitProductPriceRevision(f.db, {
    actorId: 'registered-owner', requestId: 'changed-cart-price', now: Date.now(),
    expectedRevision: String(work.publication.revision),
  }, {
    draftId: work.id, baseVersionId: f.approved.versionId, expectedDraftRevision: String(work.revision),
    expectedCaseId: work.case.caseId, expectedCaseRevision: String(work.case.revision),
    replaceVersionId: work.case.versionId, offerId: 'medium', price: '700',
    note: 'Request a lower price for the fictional medium cup.',
  });
  const review = await getProductPublicationReview(f.db, 'reviewer', request.caseId);
  await reviewProductPublication(f.db, {
    actorId: 'reviewer', requestId: 'approve-cart-price', now: Date.now(),
    expectedRevision: String(review.revision),
  }, {
    caseId: request.caseId, versionId: review.candidate.versionId,
    expectedCaseRevision: String(review.caseRevision), action: 'approve_and_publish',
    checks: { sameItem: true, accurateCover: true, eligibilityEvidence: [] },
    reason: 'Check the same fictional cup before publishing its lower price.',
  });
}

void test('a newly published price sends checkout back to the correct choice before payment', async t => {
  const f = await setup();
  t.after(f.close);
  f.signIn();
  const buyNow = crypto.randomUUID();
  const start = await f.cartApi.POST(f.request('/api/cart', { ...f.medium, requestId: buyNow, buyNow }));
  assert.equal(start.status, 200);
  const saved = await f.read();
  const instant = await f.read(buyNow);
  const before = f.sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get()!.n;
  const payments = f.sqlite.prepare('SELECT COUNT(*) AS n FROM payments').get()!.n;
  await publishLowerPrice(f);
  const oldCartBody = f.review(saved);
  const stale = await f.read();
  const medium = stale.items.find(item => item.offerId === 'medium');
  assert.ok(medium?.currentChoice?.orderable);
  assert.equal(medium.pricePaisa, 80000);
  assert.equal(medium.currentChoice.pricePaisa, 70000);
  for (const [path, body, priceChange, message] of [
    ['/api/checkout', oldCartBody, 'cart', /price changed.*cart.*confirm/i],
    [checkoutPath('/api/checkout', buyNow), { ...f.review(instant), idempotencyKey: crypto.randomUUID() },
      'buy_now', /price changed.*item.*choose again/i],
  ] as const) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await f.checkoutApi.POST(f.request(path, body));
      assert.equal(result.status, 409);
      const error = await result.json() as { code: string; priceChange: string; error: string };
      assert.equal(error.code, 'quote_changed');
      assert.equal(error.priceChange, priceChange);
      assert.match(error.error, message);
    }
  }
  // The price can also change after the payment capability check has passed.
  const parsed = parseCheckoutInput(oldCartBody);
  assert.ok(parsed.value);
  await assert.rejects(createCodOrder(f.db, f.cartHash, 'fictional-receipt',
    { ...parsed.value, customerAuthSubject: 'customer' }, Date.now(), 'customer'),
    error => error instanceof ReviewedCheckoutChangedError && error.priceChange === 'cart');
  assert.deepEqual(await f.read(), stale);
  assert.equal((await f.read(buyNow)).items[0].pricePaisa, 80000);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get()!.n, before);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM payments').get()!.n, payments);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()!.reserved, 0);

  const { versionId, publicVersionId, pricePaisa } = medium.currentChoice;
  const confirm = { itemId: medium.id, revision: medium.revision, quantity: medium.quantity,
    requestId: crypto.randomUUID(), refresh: { versionId, publicVersionId, pricePaisa } };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await f.cartApi.PATCH(new Request(f.request('/api/cart', confirm), { method: 'PATCH' }));
    assert.equal(response.status, 200);
  }
  // After confirmation, an old quote needs a fresh review of the total.
  const oldQuote = await f.checkoutApi.POST(f.request('/api/checkout', oldCartBody));
  assert.equal(oldQuote.status, 409);
  const conflict = await oldQuote.json() as { code: string; priceChange?: string };
  assert.equal(conflict.code, 'quote_changed');
  assert.equal(Object.hasOwn(conflict, 'priceChange'), false);
  const fresh = { ...f.review(await f.read()), idempotencyKey: crypto.randomUUID() };
  const place = () => f.checkoutApi.POST(f.request('/api/checkout', fresh));
  const response = await place();
  assert.equal(response.status, 201, await response.clone().text());
  const order = await response.json() as { orderNumber: string };
  const replay = await place();
  assert.equal(replay.status, 201);
  assert.deepEqual(await replay.json(), order);
  const receipt = await getOrderReceipt(f.db, order.orderNumber, null, 'customer');
  assert.equal(receipt?.items.find(item => item.offerSnapshot?.offerId === 'medium')?.unitPricePaisa, 70000);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM orders').get()!.n, Number(before) + 1);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM payments').get()!.n, Number(payments) + 1);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()!.reserved, 1);
});

void test('a price change only affects an orderable choice in the selected cart and never hides a receipt', async t => {
  const f = await setup();
  t.after(f.close);
  f.signIn();
  const saved = await f.read();
  const regular = saved.items.find(item => item.productId === f.regular.productId)!;
  const selected = await f.cartApi.GET(f.request(checkoutPath('/api/cart', undefined, regular.id)));
  assert.equal(selected.status, 200);
  const body = f.review(await selected.json() as ScopedCart);
  const place = () => f.checkoutApi.POST(f.request(checkoutPath('/api/checkout', undefined, regular.id), body));
  await publishLowerPrice(f);
  const response = await place();
  assert.equal(response.status, 201, await response.clone().text());
  const receipt = await response.json();
  const medium = f.cart.items[0];
  const selectMedium = (idempotencyKey = crypto.randomUUID()) =>
    f.checkoutApi.POST(f.request(checkoutPath('/api/checkout', undefined, medium.id), { ...f.body, idempotencyKey }));
  // Trying the first order's key with a different choice must still report the prior use.
  const reused = await selectMedium(body.idempotencyKey);
  assert.equal(reused.status, 409);
  assert.match(await reused.text(), /already used/);
  const stale = await selectMedium();
  assert.equal(stale.status, 409);
  assert.equal((await stale.json() as { priceChange: string }).priceChange, 'cart');
  assert.deepEqual(await (await place()).json(), receipt);

  const stock = await getOfferStock(f.db, 'medium');
  await pauseOfferStock(f.db, { actorId: 'registered-owner', requestId: 'pause-medium-cup',
    expectedRevision: String(stock?.revision), now: Date.now() },
    { offerId: 'medium', paused: true, reason: 'No more fictional cups available today.' });
  const unavailable = await selectMedium();
  assert.ok([409, 503].includes(unavailable.status));
  assert.equal(Object.hasOwn(await unavailable.json() as object, 'priceChange'), false);
  assert.equal(f.sqlite.prepare("SELECT reserved FROM offer_stock WHERE offer_id='medium'").get()!.reserved, 0);
});

void test('unavailable regular cart lines do not block a different choice', async t => {
  const f = await setup();
  t.after(f.close);
  await addOfferCartLine(f.db, f.cartHash, { ...f.medium, offerId: 'large', pricePaisa: 100000, requestId: crypto.randomUUID() }, Date.now());
  await confirmOfferStock(f.db, { actorId: 'registered-owner', requestId: 'buy-now-unavailable', expectedRevision: '0', now: Date.now() },
    { offerId: 'large', available: 0, independentStockConfirmed: true, reason: 'The other fictional product is no longer available.' });
  const saved = await f.read();
  assert.equal(saved.hasUnavailableItems, true);
  const buyNow = crypto.randomUUID();
  assert.equal((await f.cartApi.POST(f.request('/api/cart', { ...f.medium, requestId: buyNow, buyNow }))).status, 200);
  f.signIn();
  const view = await f.read(buyNow);
  assert.equal(view.hasUnavailableItems, false);
  const response = await f.checkoutApi.POST(f.request(checkoutPath('/api/checkout', buyNow), f.review(view)));
  assert.equal(response.status, 201, await response.text());
  assert.deepEqual(await f.read(), afterPurchase(saved, f.medium.offerId, f.medium.quantity));
});

for (const action of ['cancel', 'simulate']) {
  void test('Buy now preserves the cart after simulated Fonepay ' + (action === 'cancel' ? 'cancellation' : 'payment'), async t => {
    const f = await setup();
    t.after(f.close);
    const { env } = await import('cloudflare:workers');
    const originalFetch = globalThis.fetch;
    const origin = 'http://localhost:3018';
    const previousOrigin = Reflect.get(env, 'APP_ORIGIN');
    t.after(() => {
      globalThis.fetch = originalFetch;
      globalThis.publicCheckoutEnvironment = undefined;
      Reflect.set(env, 'APP_ORIGIN', previousOrigin);
      Reflect.deleteProperty(env, 'HASTABAZAAR_LOCAL_INVOICE_TEST');
    });
    globalThis.fetch = () => { throw new Error('No external requests in a simulated checkout.'); };
    globalThis.publicCheckoutEnvironment = 'local_staging';
    Object.assign(env, { APP_ORIGIN: origin, HASTABAZAAR_LOCAL_INVOICE_TEST: 'on' });
    assert.ok(f.sqlite.prepare('PRAGMA database_list').all().every(row => row.file === ''));
    if (!f.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name='fonepay_checkout_intents'").get())
      f.sqlite.exec(readFileSync(new URL('../drizzle/0173_fonepay_checkout.sql', import.meta.url), 'utf8'));
    const db = requireDatabase(env as unknown as { DB: D1Database });
    assert.equal(checkoutFonepay(db, 'customer')?.simulated, true);
    f.signIn();
    const saved = await f.read();
    const buyNow = crypto.randomUUID();
    assert.equal((await f.cartApi.POST(f.request('/api/cart', { ...f.medium, requestId: buyNow, buyNow }))).status, 200);
    const choice = await f.read(buyNow);
    const body = { ...f.review(choice), paymentMethod: 'fonepay' };
    const response = await f.checkoutApi.POST(f.request(checkoutPath('/api/checkout', buyNow), body));
    const order = await response.json() as { orderNumber: string; grandTotalPaisa: number };
    assert.equal(response.status, 201, JSON.stringify(order));
    assert.equal(order.grandTotalPaisa, body.reviewedQuote.payablePaisa);
    assert.deepEqual(await f.read(), afterPurchase(saved, 'medium', 2));
    const payment = await import('../app/api/account/fonepay/[orderNumber]/route');
    const result = await payment.POST(new Request(origin + '/api/account/fonepay/' + order.orderNumber, {
      method: 'POST', headers: { origin }, body: new URLSearchParams({ action }),
    }), { params: Promise.resolve({ orderNumber: order.orderNumber }) });
    assert.equal(result.status, 303);
    assert.equal(f.sqlite.prepare('SELECT payment_status FROM orders WHERE order_number=?').get(order.orderNumber)!.payment_status,
      action === 'cancel' ? 'cancelled' : 'paid');
    assert.deepEqual(await f.read(), action === 'cancel' ? saved : afterPurchase(saved, 'medium', 2));
  });
}
