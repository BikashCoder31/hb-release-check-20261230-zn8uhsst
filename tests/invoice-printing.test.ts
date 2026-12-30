import assert from 'node:assert/strict';
import test from 'node:test';
import {
  asActor,
  invoiceFixture,
  origin,
} from './helpers/invoice-printing-fixture';
import { initialRule, parseRule } from '../lib/control-centre/features';
import { readControl } from '../lib/control-centre/access';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { ncmRateFixture } from './helpers/ncm-rate-fixture';
import { hashOpaqueToken, RECEIPT_COOKIE } from '../lib/cart/session';
import { invoicePrintOptions } from '../lib/documents/invoice-print';

const key = 'invoicePrinting';
const print = { size: 'A5', copies: 2 };
void test('shop printing accepts only paper and bounded copies, and keeps packing choices separate', () => {
  const base = { mode: 'off', shops: [], checks: [] };
  assert.deepEqual(initialRule(key), {
    ...base,
    invoicePrint: { size: 'A4', copies: 1 },
  });
  assert.deepEqual(parseRule(key, base), initialRule(key));
  for (const invoicePrint of [
    null,
    {},
    { ...print, issuer: 'other' },
    { ...print, language: 'ne' },
    { ...print, size: 'wide' },
    ...[0, 1.5, 4, '2'].map((copies) => ({ ...print, copies })),
  ])
    assert.throws(() => parseRule(key, { ...base, invoicePrint }), RangeError);
  assert.throws(() =>
    parseRule('packingSlips', { ...base, invoicePrint: print }),
  );
});
void test('an anonymous checkout still needs verified contact before issuing new invoices', async (t) => {
  const f = await ncmRateFixture(t);
  globalThis.publicCheckoutActor = null;
  const checkout = await import('../app/api/checkout/route');
  const response = await checkout.POST(
    f.request({
      ...f.body,
      customerEmail: 'guest-reprint@local.hastabazaar.test',
    }),
  );
  assert.equal(response.status, 401);
  assert.equal(
    ((await response.json()) as { code: string }).code,
    'contact_verification_required',
  );
  assert.equal(
    response.headers
      .getSetCookie()
      .some((header) => header.startsWith(RECEIPT_COOKIE + '=')),
    false,
  );
});
void test('an older guest order can use shop print choices on its original receipt', async (t) => {
  const f = await invoiceFixture(t);
  globalThis.publicCheckoutActor = null;
  const params = f.params;
  const { orderNumber } = params;
  // Model a pre-account order in the private, in-memory fixture.
  const sample = 'fictional-legacy-invoice-' + crypto.randomUUID();
  const receipt = RECEIPT_COOKIE + '=' + sample;
  f.sqlite
    .prepare(
      'UPDATE orders SET customer_id=NULL, receipt_token_hash=? WHERE order_number=?',
    )
    .run(await hashOpaqueToken(sample), orderNumber);
  const api =
    await import('../app/orders/[orderNumber]/managed-invoices/[id]/print-options/route');
  const url =
    origin +
    '/orders/' +
    orderNumber +
    '/managed-invoices/' +
    params.id +
    '/print-options';
  const get = () =>
    api.GET(new Request(url, { headers: { cookie: receipt } }), {
      params: Promise.resolve(params),
    });
  assert.equal(await (await get()).json(), null);
  await saveControl(f.db, 'reviewer', {
    key,
    rule: { ...initialRule(key), mode: 'on', invoicePrint: print },
    revision: null,
    currentStart: null,
    starts: null,
    reason: 'Use two copies for guest receipts.',
  });
  const choice = await get();
  assert.equal(choice.status, 200);
  assert.deepEqual(await choice.json(), print);
  assert.match(choice.headers.get('Cache-Control')!, /no-store/);
  assert.equal(
    (await api.GET(new Request(url), { params: Promise.resolve(params) }))
      .status,
    404,
  );
});
void test('only authorized reprints use effective shop preferences and earlier invoice evidence is unchanged', async (t) => {
  const f = await invoiceFixture(t);
  const [one, two] = f.invoices;
  const api =
    await import('../app/orders/[orderNumber]/managed-invoices/[id]/print-options/route');
  const get = () =>
    api.GET(
      new Request(
        origin +
          f.path +
          '/print-options?size=thermal&copies=99&shop=secondary',
      ),
      { params: Promise.resolve(f.params) },
    );
  const rule = {
    mode: 'selected',
    shops: [one.group.shop!.id],
    checks: [],
    invoicePrint: print,
  };
  const starts = Date.now() + 600000;
  const body = {
    key,
    rule,
    starts,
    revision: null,
    currentStart: null,
    reason: 'Test smaller printouts at one shop.',
  };
  assert.equal(await invoicePrintOptions(f.db, one), null);
  await assert.rejects(saveControl(f.db, 'customer', body));
  await saveControl(f.db, 'reviewer', body);
  assert.equal(await invoicePrintOptions(f.db, one, starts - 1), null);
  assert.deepEqual(await invoicePrintOptions(f.db, one, starts), print);
  assert.equal(await invoicePrintOptions(f.db, two, starts), null);
  const current = (await readControl(f.db, key)).setting;
  const changed = {
    ...body,
    revision: current.revision,
    currentStart: starts,
    starts: null,
    rule: { ...rule, invoicePrint: { size: 'thermal', copies: 3 } },
  };
  await saveControl(f.db, 'reviewer', changed);
  await assert.rejects(saveControl(f.db, 'reviewer', changed));
  assert.deepEqual(
    await invoicePrintOptions(f.db, one, starts + 1),
    changed.rule.invoicePrint,
  );
  assert.equal(await invoicePrintOptions(f.db, two), null);
  const legacy = structuredClone(one);
  delete legacy.group.shop;
  assert.equal(await invoicePrintOptions(f.db, legacy), null);
  for (let i = 0; i < 2; i++) {
    const response = await get();
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Cache-Control')!, /no-store/);
    assert.deepEqual(await response.json(), changed.rule.invoicePrint);
  }
  asActor('foreign');
  assert.equal((await get()).status, 404);
  globalThis.publicCheckoutActor = null;
  assert.equal((await get()).status, 404);
  asActor('customer');
  await saveControl(f.db, 'reviewer', {
    ...body,
    rule: { ...rule, mode: 'paused', shops: [] },
    starts: null,
    revision: (await readControl(f.db, key)).setting.revision,
  });
  assert.equal(await (await get()).json(), null);
  assert.equal(
    (await controlPanel(f.db)).history.filter((row) => row.key === key).length,
    3,
  );
  assert.deepEqual(f.records(), f.saved);
  assert.equal(
    f.sqlite.prepare('SELECT last_number n FROM shop_invoice_counter').get()?.n,
    2,
  );
});
