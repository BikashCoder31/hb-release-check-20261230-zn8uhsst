import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import './helpers/public-checkout-runtime';
import { publicCheckoutFixture } from './helpers/public-checkout-fixture';
import { securityDatabase } from './helpers/security-database';
import { readCheckoutPaymentCapabilities } from '../lib/checkout/payment-capabilities';
import { saveControl } from '../lib/control-centre/management';
import { requireDatabase } from '../lib/db/d1';
import { retireCompanyAccount } from '../lib/payments/company-accounts';
import {
  checkoutFonepay,
  localPaymentClient,
} from '../lib/payments/fonepay-service';
import {
  readPaymentReadiness,
  runPaymentCheck,
} from '../lib/payments/local-check';
import { localPreviewBindings } from '../lib/staging/local-preview-bindings';

const { PaymentCheckResult, PaymentReadinessPanel } =
  await import('../components/admin/payment-check');

const local = localPreviewBindings(
  {
    NODE_ENV: 'development',
    HASTABAZAAR_RUNTIME_ENV: 'local_staging',
    APP_ORIGIN: 'http://localhost:3018',
    HASTABAZAAR_MAIL_MODE: 'capture',
    HASTABAZAAR_PAYMENT_MODE: 'simulated',
    HASTABAZAAR_RECIPIENT_DOMAIN: 'local.hastabazaar.test',
  },
  'serve',
);
const marked = (DB: D1Database) => requireDatabase({ DB, ...local });
const qrFixture = readFileSync(
  new URL('../drizzle/0173_fonepay_checkout.sql', import.meta.url),
  'utf8',
);

void test('payment check needs both the checked database view and current local bindings before any query', async (t) => {
  const f = securityDatabase();
  t.after(f.dispose);
  const db = marked(f.db);
  const target = checkoutFonepay(db, 'example-buyer');
  assert.ok(target?.simulated);
  assert.equal(localPaymentClient(f.db, target), null);
  assert.equal(localPaymentClient(db, { ...target, simulated: false }), null);
  assert.equal(
    localPaymentClient(db, { ...target, terminalId: 'other' }),
    null,
  );
  assert.equal((await readPaymentReadiness(f.db)).simulated, false);
  assert.equal((await runPaymentCheck(f.db, local)).passed, false);
  for (const runtime of [
    null,
    {},
    'local',
    ...[
      { APP_ORIGIN: 'http://localhost:3019' },
      { HASTABAZAAR_LOCAL_INVOICE_TEST: undefined },
      { HASTABAZAAR_RUNTIME_ENV: 'production' },
      { HASTABAZAAR_PAYMENT_MODE: 'live' },
      { HASTABAZAAR_MAIL_MODE: 'send' },
      { HASTABAZAAR_RECIPIENT_DOMAIN: 'example.test' },
      { NODE_ENV: 'production' },
      { DEPLOY_TARGET: 'hosted' },
    ].map((changes) => ({ ...local, ...changes })),
  ]) {
    const result = await runPaymentCheck(db, runtime);
    assert.equal(result.passed, false);
    assert.equal(result.steps[0].name, 'Local preview');
  }
  assert.deepEqual(f.queries, []);
});

void test('missing QR storage blocks the check and explains how to get help without disclosing SQL', async (t) => {
  const f = securityDatabase();
  t.after(f.dispose);
  const db = marked(f.db);
  const data = await readPaymentReadiness(db);
  assert.deepEqual(data, {
    cod: false,
    bank: false,
    qr: false,
    simulated: true,
    orders: true,
  });
  const result = await runPaymentCheck(db, local);
  assert.equal(result.passed, false);
  const html =
    renderToStaticMarkup(createElement(PaymentReadinessPanel, { data })) +
    renderToStaticMarkup(createElement(PaymentCheckResult, { result }));
  assert.match(html, /Test unavailable/);
  assert.match(html, /service owner/);
  assert.match(html, /business-settings#company-bank-accounts/);
  assert.doesNotMatch(html, /SELECT|fonepay_checkout_intents|no such table/i);
});

void test('the QR simulator checks waiting, repeat success, wrong amount and one refund with no writes or requests', async (t) => {
  const f = securityDatabase();
  t.after(f.dispose);
  f.sqlite.exec(qrFixture);
  f.sqlite.exec('PRAGMA query_only=ON');
  const db = marked(f.db);
  const transport = t.mock.method(globalThis, 'fetch', () => {
    throw new Error('Unexpected network call');
  });
  const [result, retry] = await Promise.all([
    runPaymentCheck(db, local),
    runPaymentCheck(db, local),
  ]);
  assert.equal(result.passed, true, JSON.stringify(result));
  assert.deepEqual(result, retry);
  assert.equal(transport.mock.callCount(), 0);
  assert.ok(
    f.queries.every(
      (sql) => /^SELECT\s/i.test(sql) && sql.includes('WHERE 1=0'),
    ),
  );
  assert.deepEqual(
    result.steps.map((step) => step.name),
    ['Test QR code', 'Test payment', 'Amount check', 'Refund retry'],
  );
  assert.ok(result.steps.every((step) => step.passed));
  const html = renderToStaticMarkup(
    createElement(PaymentCheckResult, { result }),
  );
  assert.match(html, /Payment test passed/);
  assert.match(html, /one paisa short/);
  assert.match(html, /counted once/);
  assert.doesNotMatch(html, /SIM-FONEPAY|LOCALCHECK|example-|LOCALHBTEST/);
});

void test('payment setup follows checkout account retirement and the Super Admin order pause, without changing saved records', async (t) => {
  const f = await publicCheckoutFixture({ bank: true });
  t.after(f.dispose);
  assert.ok(
    f.sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  if (
    !f.sqlite
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name='fonepay_checkout_intents'",
      )
      .get()
  )
    f.sqlite.exec(qrFixture);
  const db = marked(f.db);
  const customerId = 'customer';
  const checkout = () =>
    readCheckoutPaymentCapabilities(db, {
      cartHash: f.cartHash,
      customerId,
      fonepay: checkoutFonepay(db, customerId),
    });
  const changes = () =>
    f.sqlite.prepare('SELECT total_changes() AS n').get()!.n;
  const before = changes();
  const data = await readPaymentReadiness(db);
  assert.equal(changes(), before);
  assert.deepEqual(data, {
    cod: true,
    bank: true,
    qr: true,
    simulated: true,
    orders: true,
  });
  const offered = await checkout();
  assert.equal(data.cod, offered.cod);
  assert.equal(data.bank, offered.manual_bank);
  assert.equal(data.qr, offered.fonepay);
  const html = renderToStaticMarkup(
    createElement(PaymentReadinessPanel, { data }),
  );
  assert.match(html, /cannot tell you if a bank transfer arrived/);
  assert.doesNotMatch(html, /TEST-PUBLIC|Fictional|local.hastabazaar.test/);
  assert.ok(!html.includes(f.accountVersionId!));

  const revision = f.sqlite
    .prepare('SELECT revision FROM company_payment_account_versions WHERE id=?')
    .get(f.accountVersionId)!.revision;
  await retireCompanyAccount(
    db,
    {
      actorId: 'reviewer',
      requestId: 'local-check-retire',
      expectedRevision: String(revision),
      now: Date.now(),
    },
    {
      versionId: f.accountVersionId!,
      reason: 'Retire the test receiving account before the next order.',
    },
  );
  assert.equal((await checkout()).manual_bank, false);
  assert.equal((await readPaymentReadiness(db)).bank, false);
  await saveControl(db, 'reviewer', {
    key: 'orders',
    revision: null,
    currentStart: null,
    starts: null,
    reason: 'Pause new orders in this isolated test.',
    rule: { mode: 'paused', shops: [], checks: [] },
  });
  const saved = changes();
  assert.deepEqual(await readPaymentReadiness(db), {
    ...data,
    bank: false,
    orders: false,
  });
  assert.equal((await runPaymentCheck(db, local)).passed, true);
  assert.equal(changes(), saved);
});
