import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { publicCheckoutFixture } from './helpers/public-checkout-fixture';
import { ncmRateFixture } from './helpers/ncm-rate-fixture';
import {
  addCartItem,
  getCart,
  updateCartItem,
} from '../lib/db/repositories/cart';
import { addOfferCartLine } from '../lib/cart/offer-cart';
import { startBuyNow } from '../lib/cart/buy-now';
import { getCheckoutCart } from '../lib/cart/selection';
import { readCartLimits } from '../lib/cart/limits';
import { readControl } from '../lib/control-centre/access';
import {
  initialRule,
  parseRule,
  type Rule,
  type Feature,
} from '../lib/control-centre/features';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import {
  readDeliveryFunding,
  deliveryFundingPlan,
} from '../lib/checkout/delivery-funding';
import { priceDeliveryOffer } from '../lib/checkout/delivery-offer';
import { ncmRateCheckout } from '../lib/delivery/ncm-checkout';
import { prepareSellerParcels } from '../lib/operations/parcels';
import {
  cancellationPreview,
  cancelSelectedParcels,
} from '../lib/cancellation/repository';
import { getSellerOrderDetail } from '../lib/db/repositories/fulfillment';
import { getOrderReceipt } from '../lib/db/repositories/orders';
import { parseReviewedCheckoutQuote } from '../lib/checkout/reviewed-quote';
import { readSavedSellerShipmentCharges } from '../lib/returns/seller-shipment-delivery';

type Fixture = Pick<
  Awaited<ReturnType<typeof publicCheckoutFixture>>,
  'db' | 'sqlite'
>;
function independentReviewer({ sqlite }: Fixture) {
  sqlite.exec(`INSERT INTO users(id,email,display_name,status,created_at,updated_at)
    VALUES('rates-check','checker@local.hastabazaar.test','Fictional checker','active',1,1);
    INSERT INTO user_roles(user_id,role,assigned_at) VALUES('rates-check','super_admin',1)`);
}
async function edit(
  f: Fixture,
  key: Feature,
  fields: Partial<Rule>,
  starts: number | null = null,
) {
  const { setting } = await readControl(f.db, key);
  const rule = { ...setting.rule, ...fields };
  await saveControl(f.db, 'reviewer', {
    key,
    revision: setting.revision,
    starts,
    currentStart: setting.planned?.at ?? null,
    reason: 'Check the agreed delivery settings in an isolated shop',
    rule,
  });
  const panel = await controlPanel(f.db);
  const proposal = panel.requests.find((row) => row.change.key === key);
  if (proposal) {
    const approval = {
      key,
      decision: 'approve',
      id: proposal.id,
      reason: 'Compare the amount with the agreed funding',
    };
    assert.equal(panel.settings[key].revision, setting.revision);
    await saveControl(
      f.db,
      panel.secondReviewer ? 'rates-check' : 'reviewer',
      approval,
    );
  }
  return (await readControl(f.db, key)).setting;
}
const funding = {
  deliveryBudgetRs: 100,
  deliveryMinimumRs: 500,
  deliveryCapRs: 100,
};
const weights = { includedGrams: 1000, maxGrams: 2000, extraBpsPerKg: 5000 };

void test('cart limits apply to mixed cart formats, Buy now and chosen lines without removing earlier choices', async (t) => {
  const f = await ncmRateFixture(t);
  const api = await import('../app/api/checkout/ncm-quote/route');
  const checkout = await import('../app/api/checkout/route');
  const [choice, legacy] = (await getCart(f.db, f.cartHash)).items;
  const early = await readCartLimits(f.db);
  const limit = { cartLines: 1, itemQuantity: 1 };
  await edit(f, 'cartLimits', limit);
  await assert.rejects(f.db.batch(early.guards()));
  assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
  assert.match(
    (await getCheckoutCart(f.db, f.cartHash)).selectionError!,
    /up to 1/,
  );
  assert.equal(
    (await getCheckoutCart(f.db, f.cartHash, 'customer', choice.id)).itemCount,
    1,
  );
  assert.equal((await api.POST(f.preview())).status, 409);
  assert.notEqual((await checkout.POST(f.request(f.body))).status, 201);
  assert.deepEqual(f.requests, []);
  await assert.rejects(
    addCartItem(f.db, f.cartHash, legacy.productId, 1, Date.now()),
    /up to 1/,
  );
  await assert.rejects(
    updateCartItem(f.db, f.cartHash, legacy.id, 2, Date.now()),
    /up to 1/,
  );
  await assert.rejects(
    startBuyNow(
      f.db,
      'buy-' + 'a'.repeat(64),
      {
        productId: legacy.productId,
        quantity: 2,
        pricePaisa: legacy.pricePaisa!,
      },
      Date.now(),
    ),
    /up to 1/,
  );
  const option = {
    productId: choice.productId,
    pricePaisa: 100000,
    quantity: 1,
    offerId: 'large',
    versionId: choice.offerVersionId!,
    publicVersionId: choice.publicVersionId!,
    requestId: crypto.randomUUID(),
  };
  await assert.rejects(
    addOfferCartLine(f.db, f.cartHash, option, Date.now()),
    /can hold 1/,
  );
  const starts = Date.now() + 180000;
  await edit(f, 'cartLimits', { cartLines: 5 }, starts);
  assert.equal(
    (await readControl(f.db, 'cartLimits', null, starts)).setting.rule
      .cartLines,
    5,
  );
  await edit(f, 'cartLimits', { mode: 'paused' });
  assert.equal(
    (await readControl(f.db, 'cartLimits', null, starts)).enabled,
    false,
  );
  await addOfferCartLine(f.db, f.cartHash, option, Date.now());
  await edit(f, 'cartLimits', { mode: 'on' });
  await addOfferCartLine(f.db, f.cartHash, option, Date.now());
  assert.equal((await getCart(f.db, f.cartHash)).itemCount, 3);
});

void test('approved NCM rates use the exact weights, enforce scheduled limits and block stale quotes without a fallback', async (t) => {
  const f = await ncmRateFixture(t);
  const api = await import('../app/api/checkout/ncm-quote/route');
  const { env } = await import('cloudflare:workers');
  const service = ncmRateCheckout(env)!;
  const { items } = await getCart(f.db, f.cartHash);
  const quote = () =>
    service.quote(
      f.db,
      items.map((row) => row.sellerId),
      f.body.address,
      true,
      items,
    );
  const legacy = await quote();
  assert.equal(legacy.deliveryPaisa, 38000);
  await edit(f, 'ncmWeights', { mode: 'on', ...weights });
  independentReviewer(f);
  await assert.rejects(f.db.batch(legacy.guards()));
  f.sqlite
    .prepare(
      'UPDATE products SET packed_weight_grams=CASE WHEN id=? THEN 1500 ELSE 1000 END',
    )
    .run(f.productId);
  const now = await quote();
  assert.equal(now.deliveryPaisa, 42250);
  await f.db.batch(now.guards());
  const started = Date.now() + 240000;
  await edit(f, 'ncmWeights', { maxGrams: 1200 }, started);
  assert.equal(
    (await readControl(f.db, 'ncmWeights', null, started)).setting.rule
      .maxGrams,
    1200,
  );
  await edit(f, 'ncmWeights', { mode: 'paused' });
  assert.equal(
    (await readControl(f.db, 'ncmWeights', null, started)).setting.rule.mode,
    'paused',
  );
  await assert.rejects(f.db.batch(now.guards()));
  const calls = [...f.requests];
  const blocked = await api.POST(f.preview());
  assert.equal(blocked.status, 503);
  assert.match(await blocked.text(), /paused/);
  assert.deepEqual(f.requests, calls);
  await edit(f, 'ncmWeights', { mode: 'on', maxGrams: 1200 });
  await assert.rejects(quote(), /over 1.2 kg/);
  assert.deepEqual(f.requests, calls);
  await edit(f, 'ncmWeights', { mode: 'off' });
  assert.equal((await quote()).deliveryPaisa, 38000);
});

void test('platform discount preserves gross courier charges, freezes shop cash and unit allocations, and spends only once', async (t) => {
  const f = await ncmRateFixture(t);
  independentReviewer(f);
  const api = await import('../app/api/cart/route');
  const checkout = await import('../app/api/checkout/route');
  const preview = async () => {
    const headers = f.request().headers;
    headers.set('x-hb-checkout-preview', '1');
    const res = await api.GET(
      new Request('https://public-checkout.test/api/cart', { headers }),
    );
    return res.json() as Promise<{
      deliveryOffer?: { capPaisa: number; revision: string };
    }>;
  };
  await edit(f, 'deliverySubsidy', {
    mode: 'selected',
    shops: ['registered'],
    ...funding,
  });
  assert.equal((await preview()).deliveryOffer, undefined);
  const approved = await edit(f, 'deliverySubsidy', {
    mode: 'selected',
    shops: ['registered', 'secondary'],
    ...funding,
  });
  assert.deepEqual((await preview()).deliveryOffer, {
    revision: approved.revision,
    capPaisa: 10000,
  });
  const before = await readDeliveryFunding(f.db);
  const deliverySaving = {
    revision: approved.revision!,
    amountPaisa: 10000,
    grossPaisa: 38000,
  };
  const body = {
    ...f.body,
    reviewedQuote: {
      ...f.body.reviewedQuote,
      deliverySaving,
      deliveryPaisa: 28000,
      payablePaisa: 128000,
    },
  };
  assert.equal((await checkout.POST(f.request(f.body))).status, 409);
  const forged = {
    ...body.reviewedQuote,
    deliverySaving: { ...deliverySaving, revision: 'bad' },
  };
  assert.equal(
    (await checkout.POST(f.request({ ...body, reviewedQuote: forged }))).status,
    409,
  );
  assert.equal((await readDeliveryFunding(f.db)).spentPaisa, 0);
  assert.throws(() =>
    parseReviewedCheckoutQuote({
      ...body.reviewedQuote,
      deliverySaving: { ...deliverySaving, grossPaisa: 38001 },
    }),
  );
  assert.throws(() =>
    parseReviewedCheckoutQuote({
      ...body.reviewedQuote,
      deliverySaving: { ...deliverySaving, amountPaisa: -1 },
    }),
  );
  const response = await checkout.POST(f.request(body));
  assert.equal(response.status, 201, await response.clone().text());
  const result = (await response.json()) as {
    orderNumber: string;
    grandTotalPaisa: number;
  };
  assert.equal(result.grandTotalPaisa, 128000);
  await assert.rejects(f.db.batch(before.guards()));
  const saved = f.sqlite
    .prepare(
      'SELECT id,delivery_rate_snapshot_json AS delivery FROM orders WHERE order_number=?',
    )
    .get(result.orderNumber)!;
  const charges = await readSavedSellerShipmentCharges(
    f.db,
    String(saved.id),
    28000,
    ['registered', 'secondary'],
  );
  assert.deepEqual(
    [...charges.values()].sort((a, b) => a - b),
    [12526, 15474],
  );
  assert.equal(
    JSON.parse(String(saved.delivery)).ncm.shipments[0].amountPaisa,
    17000,
  );
  const receipt = await getOrderReceipt(
    f.db,
    result.orderNumber,
    null,
    'customer',
  );
  assert.equal(receipt?.deliverySavingPaisa, 10000);
  assert.equal(receipt?.deliveryChargePaisa, 28000);
  assert.deepEqual(
    receipt?.shopDeliveryFees
      ?.map((row) => row.amountPaisa)
      .sort((a, b) => a - b),
    [12526, 15474],
  );
  assert.equal(
    (await deliveryFundingPlan(f.db, ['registered'], 90000)).offer,
    undefined,
  );
  await assert.rejects(
    edit(f, 'deliverySubsidy', { mode: 'on', shops: [] }),
    /enough in the budget/,
  );
  await edit(f, 'deliverySubsidy', { mode: 'paused', shops: [] });
  assert.equal((await checkout.POST(f.request(body))).status, 201);
  assert.equal((await readDeliveryFunding(f.db)).spentPaisa, 10000);
  assert.equal((await readDeliveryFunding(f.db)).orders, 1);
  const orderId = String(saved.id);
  assert.deepEqual(
    (
      await getSellerOrderDetail(f.db, orderId, 'secondary')
    )?.shopDeliveryFees?.map((row) => row.amountPaisa),
    [15474],
  );
  await prepareSellerParcels(f.db, {
    orderId,
    actorId: 'reviewer',
    requestId: 'delivery-contribution-parcels',
    now: Date.now(),
  });
  const due = f.sqlite
    .prepare(`SELECT j.seller_id,p.cod_due_paisa FROM shipping_jobs j JOIN shipping_parcels p
    ON p.shipping_job_id=j.id WHERE j.order_id=? ORDER BY j.seller_id`)
    .all(orderId);
  assert.deepEqual(
    due.map((row) => [row.seller_id, row.cod_due_paisa]),
    [
      ['registered', 92526],
      ['secondary', 35474],
    ],
  );
  const access = { orderNumber: result.orderNumber, customerId: 'customer' },
    sellerIds = ['registered'];
  const change = await cancellationPreview(f.db, access, sellerIds);
  assert.equal(change.next.total, 35474);
  await cancelSelectedParcels(f.db, access, {
    sellerIds,
    fingerprint: change.fingerprint,
    now: Date.now(),
    requestId: 'cancel-discounted-parcel',
    note: 'Cancel just the selected fictional parcel.',
  });
  const after = await getOrderReceipt(
    f.db,
    result.orderNumber,
    null,
    'customer',
  );
  assert.equal(after?.grandTotalPaisa, 35474);
  assert.equal(after?.deliveryChargePaisa, 15474);
  assert.deepEqual(
    after?.shopDeliveryFees?.map((row) => row.amountPaisa),
    [15474],
  );
  assert.equal((await readDeliveryFunding(f.db)).spentPaisa, 10000);
});

void test('manual rates can be fully funded, a late pause rolls back the entire order and stale awards do not spend', async (t) => {
  const f = await publicCheckoutFixture();
  t.after(() => {
    globalThis.publicCheckoutActor = null;
    f.dispose();
  });
  globalThis.publicCheckoutDb = f.db;
  globalThis.publicCheckoutActor = {
    userId: 'customer',
    authSubject: 'customer',
    email: f.body.customerEmail,
  };
  const checkout = await import('../app/api/checkout/route');
  const rule = await edit(f, 'deliverySubsidy', {
    ...funding,
    deliveryBudgetRs: 200,
    deliveryCapRs: 200,
    mode: 'on',
  });
  const deliverySaving = {
    revision: rule.revision!,
    amountPaisa: 15000,
    grossPaisa: 15000,
  };
  const body = {
    ...f.body,
    reviewedQuote: {
      ...f.body.reviewedQuote,
      deliverySaving,
      deliveryPaisa: 0,
      payablePaisa: 80000,
    },
  };
  f.sqlite
    .exec(`CREATE TRIGGER late_pause_delivery_offer AFTER INSERT ON payments BEGIN
    UPDATE marketplace_settings SET value=json_set(value,'$.rule.mode','paused') WHERE key='control:deliverySubsidy'; END`);
  assert.equal((await checkout.POST(f.request(body))).status, 409);
  assert.equal((await readDeliveryFunding(f.db)).orders, 0);
  assert.equal((await getCart(f.db, f.cartHash)).itemCount, 1);
  f.sqlite.exec('DROP TRIGGER late_pause_delivery_offer');
  const placed = await checkout.POST(f.request(body));
  assert.equal(placed.status, 201, await placed.clone().text());
  assert.equal((await readDeliveryFunding(f.db)).spentPaisa, 15000);
  const order = (await placed.json()) as { orderNumber: string };
  const receipt = await getOrderReceipt(
    f.db,
    order.orderNumber,
    null,
    'customer',
  );
  assert.equal(receipt?.deliverySavingPaisa, 15000);
  assert.equal(receipt?.grandTotalPaisa, 80000);
});

void test('only valid amounts, bounded caps and supported weight rules can enter a reviewed order', () => {
  for (const [key, values] of [
    ['cartLimits', { cartLines: 21 }],
    ['cartLimits', { itemQuantity: 0 }],
    ['ncmWeights', { extraBpsPerKg: 0 }],
    ['ncmWeights', { maxGrams: 999 }],
    ['deliverySubsidy', { deliveryBudgetRs: 99 }],
    ['deliverySubsidy', { deliveryCapRs: 2.1 }],
  ] as const) {
    assert.throws(
      () => parseRule(key, { ...initialRule(key), mode: 'on', ...values }),
      RangeError,
    );
  }
  const result = priceDeliveryOffer(
    { revision: 'sample', capPaisa: 10000 },
    { chargePaisa: 22500, baseChargePaisa: 15000 },
    ['shop1', 'shop2'],
  )!;
  assert.deepEqual(
    result.charges.map((row) => row.amountPaisa),
    [8333, 4167],
  );
  assert.equal(result.chargePaisa, 12500);
});
