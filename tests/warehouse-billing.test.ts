import assert from 'node:assert/strict';
import test from 'node:test';
import {
  validateNativeReceipt,
  type NativeReceiptRow,
} from '../lib/operations/native-form-health';
import { readControl } from '../lib/control-centre/access';
import { saveControl, controlPanel } from '../lib/control-centre/management';
import {
  warehouseBills,
  sellerWarehouseBills,
} from '../lib/orders/warehouse-billing';
import { warehouseFixture } from './helpers/warehouse-inventory-fixture';
import { post, state } from './helpers/cancellation-fulfillment-fixture';

const seller = { userId: 'registered-owner', sellerId: 'registered' };

void test('Warehouse bills freeze each accepted fee, protect owner consent and keep issue and credit receipts after a pause', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  const { POST } = await import('../app/api/warehouse-bills/route');
  const request = (
    body: Record<string, unknown>,
    actor = seller.userId,
    intendedActor = actor,
  ) => {
    state.actor = actor;
    return POST(post('/api/warehouse-bills', body, intendedActor));
  };
  const { db, sqlite } = f;
  // The route binds receipt metadata from its isolated runtime on each request.
  const { env } = await import('cloudflare:workers');
  Object.assign(env, { HASTABAZAAR_RELEASE_ID: 'warehouse-check' });
  t.after(() => {
    Reflect.deleteProperty(env, 'HASTABAZAAR_RELEASE_ID');
  });
  const change = async (
    storageFeePaisa: number,
    shops = ['registered'],
    starts: number | null = null,
  ) => {
    const key = 'warehouseBilling',
      { setting } = await readControl(db, key);
    const rule = {
      mode: shops.length ? 'selected' : 'paused',
      shops,
      checks: [],
      storageFeePaisa,
    };
    await saveControl(db, 'reviewer', {
      key,
      reason: 'Check only the fictional warehouse fee.',
      revision: setting.revision,
      currentStart: setting.planned?.at ?? null,
      starts,
      rule,
    });
    const panel = await controlPanel(db);
    const pending = panel.requests.find((r) => r.change.key === key);
    if (pending) {
      assert.equal(
        (await readControl(db, key)).setting.revision,
        setting.revision,
      );
      const approval = {
        decision: 'approve',
        key,
        id: pending.id,
        reason: 'Reviewed the fee against the test lot.',
      };
      await saveControl(
        db,
        panel.secondReviewer ? 'second' : 'reviewer',
        approval,
      );
    }
  };
  await assert.rejects(change(2500), /bin|courier/);
  await f.station();
  await f.setup('warehouseCustody');
  await f.setup('warehouseInventory');
  await change(2500);
  assert.equal(
    (await readControl(db, 'warehouseBilling', 'registered')).enabled,
    true,
  );
  sqlite.exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at) VALUES ('second','second','second@local.hastabazaar.test','Second staff member','active',1,1);
  INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('second','super_admin',1)`);
  await change(2500, ['maker']);
  const original = await f.send(await f.receive());
  assert.equal((await f.read()).bills.length, 0);
  await f.step('return');
  const stale = await f.receive();
  await change(2575);
  await assert.rejects(f.send(stale), /changed/);
  const next = await f.receive();
  const receipt = await f.send(next);
  assert.deepEqual(await f.send(next), receipt);
  await f.step('fee', { amountPaisa: 1550 });
  await f.step('return');
  await change(9900);
  assert.deepEqual(
    await warehouseBills(db, { ...seller, userId: 'customer' }),
    [],
  );
  const { bills, enabled } = await sellerWarehouseBills(db, seller);
  assert.equal(enabled, true);
  assert.equal(bills.length, 1);
  assert.equal(bills[0].amountPaisa, 2575);
  const accept = {
    action: 'accept',
    lotId: receipt.lot!.lotId,
    amountPaisa: 2575,
    confirmed: true,
  };
  assert.equal(
    (await request({ ...accept, lotId: original.lot!.lotId })).status,
    403,
  );
  assert.equal((await request({ ...accept, amountPaisa: 1 })).status, 409);
  assert.equal((await request({ ...accept, confirmed: false })).status, 400);
  assert.equal((await request(accept, seller.userId, 'customer')).status, 403);
  assert.equal((await request(accept, 'reviewer')).status, 403);
  const first = await request(accept);
  assert.equal(first.status, 200, await first.clone().text());
  const report = (await f.read()).reports[0];
  assert.deepEqual(
    [
      report.received,
      report.returned,
      report.costs,
      report.billed,
      report.credits,
    ],
    [2, 2, 1550, 2575, 0],
  );
  const remaining = await f.send(await f.receive());
  const later = { ...accept, amountPaisa: 9900, lotId: remaining.lot!.lotId };
  const cutoff = Date.now() + 120000;
  await change(9900, [], cutoff);
  f.setClock(cutoff);
  assert.equal((await sellerWarehouseBills(db, seller)).enabled, false);
  assert.equal((await request(later)).status, 403);
  assert.equal((await request({ ...later, action: 'decline' })).status, 200);
  assert.deepEqual(await (await request(accept)).json(), await first.json());
  assert.equal((await request({ ...accept, action: 'decline' })).status, 409);
  const credit = {
    ...accept,
    action: 'credit',
    reason: 'Full credit for a fictional fee.',
  };
  assert.equal((await request(credit)).status, 403);
  assert.equal((await request(credit, 'reviewer')).status, 200);
  assert.equal((await request(credit, 'reviewer')).status, 200);
  assert.equal((await request(credit, 'second')).status, 409);
  assert.equal((await f.read()).reports[0].credits, 2575);
  const saved = await sellerWarehouseBills(db, seller);
  assert.equal(
    saved.bills.find((b) => b.lotId === credit.lotId)?.creditedAt,
    cutoff,
  );
  assert.equal(
    saved.bills.find((b) => b.lotId === credit.lotId)?.creditedBy,
    null,
  );
  assert.throws(
    () =>
      sqlite.exec(
        "UPDATE audit_logs SET command_result_json='{}' WHERE action='warehouse.accept'",
      ),
    /immutable/,
  );
  assert.equal(
    sqlite
      .prepare(
        "SELECT COUNT(*) n FROM audit_logs WHERE action='warehouse.credit'",
      )
      .get()?.n,
    1,
  );
  const rows = await db
    .prepare(`SELECT id, action, subject_type AS subjectType, subject_id AS subjectId, actor_id AS actorId,
    request_id AS requestId, command_result_json AS result, next_json AS metadata, created_at AS observedAt,
    command_key AS commandKey, command_digest AS commandDigest FROM audit_logs
    WHERE action IN ('warehouse.accept','warehouse.decline','warehouse.credit')`)
    .all<NativeReceiptRow>();
  assert.equal(rows.results.length, 3);
  for (const row of rows.results) {
    const check = (entry: NativeReceiptRow) =>
      validateNativeReceipt(db, entry, 'local_staging', 'warehouse-check');
    assert.equal(
      (await check(row))?.formId,
      row.action === 'warehouse.credit'
        ? 'staff.warehouse-credit'
        : 'seller.warehouse-fee',
    );
    assert.equal(await check({ ...row, actorId: 'other' }), null);
    assert.equal(
      await check({
        ...row,
        result: JSON.stringify({ ...JSON.parse(row.result), amountPaisa: 1 }),
      }),
      null,
    );
  }
  // A damaged fee setting blocks new intake, never safe returns or history.
  sqlite
    .prepare(
      "UPDATE marketplace_settings SET value=? WHERE `key`='control:warehouseBilling'",
    )
    .run('{}');
  const fallback = await f.read();
  assert.equal(fallback.billingUnavailable, true);
  assert.equal(fallback.offers.length, 0);
  assert.equal(fallback.bills.length, 2);
  await f.step('return');
  assert.equal((await f.read()).current.length, 0);
});
