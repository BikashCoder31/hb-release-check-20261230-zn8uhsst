import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import test from 'node:test';
import { publicCheckoutFixture } from './helpers/public-checkout-fixture';
import { getCheckoutPolicyContext } from '../lib/checkout/policy-context';
import { readControl } from '../lib/control-centre/access';
import { initialRule, parseRule } from '../lib/control-centre/features';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { readCustomerAftercareContext } from '../lib/returns/customer-aftercare-context';
import {
  displayWindows,
  purchaseWindows,
} from '../lib/returns/purchase-windows';
import { returnWindows, standardWindows } from '../lib/returns/windows';
import {
  evaluateReturnEligibility,
  parseReturnPolicySnapshot,
} from '../lib/returns/validation';

const key = 'returnExtensions';
const longer = {
  generalRequestWindowDays: 12,
  sealedGoodsWindowDays: 22,
  deliveryDamageEvidenceWindowHours: 72,
};

void test('return settings cannot shorten the promises, change eligibility or target selected shops', () => {
  const initial = initialRule(key);
  assert.equal(initial.mode, 'off');
  assert.deepEqual(initial.returnWindows, {
    generalRequestWindowDays: 7,
    sealedGoodsWindowDays: 15,
    deliveryDamageEvidenceWindowHours: 48,
  });
  for (const invalid of [
    { generalRequestWindowDays: 6 },
    { generalRequestWindowDays: 23 },
    { generalRequestWindowDays: 8.5 },
    { sealedGoodsWindowDays: 14 },
    { sealedGoodsWindowDays: 91 },
    { deliveryDamageEvidenceWindowHours: 47 },
    { deliveryDamageEvidenceWindowHours: 721 },
    { deliveryDamageEvidenceWindowHours: '75' },
    { changeOfMindEnabled: false },
    { highValueRefundThresholdPaisa: 100000000 },
  ]) {
    assert.throws(
      () =>
        parseRule(key, {
          ...initial,
          mode: 'on',
          returnWindows: { ...longer, ...invalid },
        }),
      RangeError,
    );
  }
  assert.throws(
    () => parseRule(key, { ...initial, mode: 'selected', shops: ['one'] }),
    RangeError,
  );
  assert.throws(
    () =>
      parseRule('orders', { ...initialRule('orders'), returnWindows: longer }),
    RangeError,
  );
});

void test('an approved time change binds checkout, rolls back an in-flight change and survives a pause and replay', async (t) => {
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
  const counts = () =>
    f.sqlite
      .prepare(
        'SELECT (SELECT COUNT(*) FROM orders) AS orders, (SELECT COUNT(*) FROM payments) AS payments',
      )
      .get()!;
  const initial = counts();
  const edit = async (mode: 'on' | 'paused', starts: number | null = null) => {
    const { setting } = await readControl(f.db, key);
    await saveControl(f.db, 'reviewer', {
      key,
      rule: { ...setting.rule, mode, returnWindows: longer },
      starts,
      currentStart: setting.planned?.at ?? null,
      revision: setting.revision,
      reason: 'Check the time promised to buyers before opening this offer.',
    });
    const request = (await controlPanel(f.db)).requests.find(
      (row) => row.change.key === key,
    );
    if (mode === 'on') {
      assert.ok(request);
      const decision = {
        key,
        decision: 'approve',
        id: request.id,
        reason: 'Checked the time and the payout risk.',
      };
      await assert.rejects(
        saveControl(f.db, 'reviewer', decision),
        /Another Super Admin/,
      );
      await saveControl(f.db, 'return-check', decision);
    }
  };
  await assert.rejects(edit('on'), /second Super Admin/);
  f.sqlite
    .exec(`INSERT INTO users(id,email,display_name,status,created_at,updated_at)
    VALUES('return-check','return-check@local.hastabazaar.test','Independent checker','active',1,1);
    INSERT INTO user_roles(user_id,role,assigned_at) VALUES('return-check','super_admin',1)`);
  const starts = Date.now() + 300000;
  await edit('on', starts);
  assert.deepEqual(
    (await purchaseWindows(f.db, undefined, starts - 1)).windows,
    standardWindows,
  );
  const future = await purchaseWindows(f.db, undefined, starts);
  assert.deepEqual(future.windows, longer);
  await assert.rejects(f.db.batch(future.guards()));
  await edit('paused');
  assert.deepEqual(
    (await purchaseWindows(f.db, undefined, starts)).windows,
    standardWindows,
  );
  await edit('on');
  assert.deepEqual(await displayWindows(f.db), longer);
  assert.equal((await checkout.POST(f.request())).status, 409);
  const policyContext = await getCheckoutPolicyContext(longer);
  assert.notEqual(policyContext, f.policyContext);
  const accepted = {
    ...f.body,
    reviewedQuote: { ...f.body.reviewedQuote, policyContext },
  };
  f.sqlite.exec(`CREATE TRIGGER pause_extra_time AFTER INSERT ON payments BEGIN
    UPDATE marketplace_settings SET value=json_set(value,'$.rule.mode','paused') WHERE key='control:returnExtensions'; END`);
  assert.equal((await checkout.POST(f.request(accepted))).status, 409);
  assert.deepEqual(counts(), initial);
  f.sqlite.exec('DROP TRIGGER pause_extra_time');
  const placed = await checkout.POST(f.request(accepted));
  assert.equal(placed.status, 201, await placed.clone().text());
  const { orderNumber } = (await placed.json()) as { orderNumber: string };
  const snapshot = () =>
    f.sqlite
      .prepare(`SELECT o.id, o.order_number AS number, o.return_policy_snapshot_json AS policy,
    a.terms_snapshot_json AS terms FROM orders o JOIN order_policy_acceptances a ON a.order_id=o.id WHERE o.order_number=?`)
      .get(orderNumber)!;
  const receipt = snapshot();
  const saved = parseReturnPolicySnapshot(String(receipt.policy));
  assert.deepEqual(returnWindows(saved), longer);
  assert.deepEqual(
    returnWindows(JSON.parse(String(receipt.terms)).returns),
    longer,
  );
  await edit('paused');
  assert.deepEqual(await displayWindows(f.db), standardWindows);
  assert.deepEqual(
    (await purchaseWindows(f.db, String(receipt.id))).windows,
    longer,
  );
  assert.equal((await checkout.POST(f.request(accepted))).status, 201);
  assert.deepEqual(snapshot(), receipt);
  assert.equal(counts().orders, Number(initial.orders) + 1);
  const care = await readCustomerAftercareContext(f.db, {
    orderNumber: String(receipt.number),
    receiptTokenHash: null,
    customerId: 'customer',
  });
  assert.deepEqual(care?.policy, {
    generalDays: 12,
    sealedDays: 22,
    damageHours: 72,
    changeOfMindEnabled: true,
  });
  const deliveredAt = Date.UTC(2026, 10, 1);
  const eligible = (
    hours: number,
    reason: 'damaged' | 'change_of_mind',
    originalSealIntact = false,
  ) =>
    evaluateReturnEligibility({
      now: deliveredAt + hours * 3600000,
      deliveredAt,
      reason,
      originalSealIntact,
      policy: saved,
      productReturnEligible: true,
    }).decision;
  assert.equal(eligible(12 * 24, 'change_of_mind'), 'eligible');
  assert.equal(eligible(13 * 24, 'change_of_mind'), 'ineligible');
  assert.equal(eligible(22 * 24, 'change_of_mind', true), 'manual_review');
  assert.equal(eligible(23 * 24, 'change_of_mind', true), 'ineligible');
  assert.equal(eligible(72, 'damaged'), 'eligible');
  assert.equal(eligible(73, 'damaged'), 'manual_review');
});
