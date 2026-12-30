import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { packedWeightSchemaAvailable } from '../lib/shipping/packed-weight-storage';
import { transitionSellerFulfillment } from '../lib/db/repositories/fulfillment';
import {
  fixture,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { saveControl } from '../lib/control-centre/management';
import {
  parcelToolsAccess,
  type ParcelPreview,
  type ParcelScan,
} from '../lib/orders/parcel-tools';

const path = '/api/seller/orders/parcels';
const send = async (body: Record<string, unknown>, actor = state.actor) => {
  const { POST } = await import('../app/api/seller/orders/parcels/route');
  return POST(post(path, body, actor));
};
async function read<T>(body: Record<string, unknown>): Promise<T> {
  const result = await send(body);
  assert.equal(result.status, 200, await result.clone().text());
  assert.match(result.headers.get('Cache-Control')!, /no-store/);
  return (await result.json()) as T;
}
const preview = (id: string, ...others: string[]) => ({
  action: 'preview',
  orderIds: [id, ...others],
  paper: 'label',
});
async function issue(orderId: string) {
  const request = preview(orderId);
  const first = await read<ParcelPreview>(request);
  const print = { ...request, action: 'print', revision: first.revision };
  const result = await read<ParcelPreview>(print);
  assert.deepEqual(result, first);
  return { code: result.rows[0]!.label!.code, print };
}

void test('a label is opaque, private, issued on print and scanned without moving the order', async (t) => {
  const f = await commerceOrderFixture(true);
  t.after(async () => {
    state.db = null;
    await f.dispose();
  });
  state.db = f.database;
  state.actor = 'user-a';
  const req = preview(f.orderId);
  const before = await read<ParcelPreview>(req);
  const first = before.rows[0]!;
  assert.match(first.label!.code, /^[0-9A-HJKMNP-TV-Z]{16}$/);
  assert.equal(first.label!.code, first.label!.barcode.value);
  assert.match(first.label!.qr.path, /^M/);
  const inspect = { action: 'scan', code: first.label!.code };
  assert.equal((await send(inspect)).status, 404);
  assert.match(JSON.stringify(first.slip), /Craft A/);
  assert.doesNotMatch(
    JSON.stringify(before),
    /Craft B|SKU-B|Kathmandu|buyer|amount|sellerId|payment|phone|snapshot|user-a|user-b/i,
  );
  assert.equal((await send(req, 'user-b')).status, 403);
  assert.equal((await send({ ...req, sellerId: 'seller-b' })).status, 400);
  assert.equal(
    (await send({ ...req, orderIds: [f.orderId, f.orderId] })).status,
    400,
  );
  const { POST } = await import('../app/api/seller/orders/parcels/route');
  const cross = post(path, req, state.actor);
  cross.headers.set('origin', 'https://other.test');
  assert.equal((await POST(cross)).status, 403);
  const { code, print } = await issue(f.orderId);
  assert.deepEqual(await read(print), before);
  const scanned = await read<ParcelScan>({
    ...inspect,
    code: code.toLowerCase().match(/.{4}/g)!.join('-'),
  });
  assert.equal(scanned.checked, false);
  assert.equal(scanned.handover, null);
  const check = {
    ...inspect,
    action: 'check',
    revision: scanned.revision,
    confirmed: true,
  };
  assert.equal((await send({ ...check, confirmed: false })).status, 400);
  assert.equal((await send({ ...check, revision: 'old' })).status, 409);
  assert.equal((await read<ParcelScan>(check)).checked, true);
  assert.equal((await read<ParcelScan>(check)).checked, true);
  assert.equal((await read<ParcelScan>(inspect)).checked, true);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM parcel_operation_events WHERE action IN ('shop_check','shop_label')",
      )
      .get()!.n,
    2,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT fulfillment_status AS s FROM order_items WHERE seller_id='seller-a'",
      )
      .get()!.s,
    'confirmed',
  );
  state.actor = 'user-b';
  assert.equal((await send(inspect)).status, 404);
  const other = await issue(f.orderId);
  assert.notEqual(other.code, code);
  state.actor = 'user-a';
  f.sqlite
    .prepare(
      "UPDATE order_items SET fulfillment_status='packing' WHERE seller_id='seller-a'",
    )
    .run();
  assert.equal((await send(check)).status, 409);
  assert.equal((await send(print)).status, 409);
  assert.equal((await read<ParcelScan>(inspect)).checked, false);
  await f.deliver();
  assert.equal((await send(inspect)).status, 404);
  assert.equal((await read<ParcelPreview>(req)).rows[0], null);
});

void test('limits, scheduled changes and holds apply to mixed batches and old labels', async (t) => {
  const f = await fixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  state.actor = 'registered-owner';
  const sellerId = String(f.rows[0].sellerId);
  const admin = String(
    f.sqlite
      .prepare(
        "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
      )
      .get()!.user_id,
  );
  const settings = {
    revision: null,
    currentStart: null,
    starts: null,
    reason: 'Use smaller batches in this shop.',
  };
  await saveControl(f.db, admin, {
    ...settings,
    key: 'bulkPacking',
    rule: { mode: 'selected', shops: [sellerId], checks: [], batchLimit: 2 },
  });
  assert.equal((await parcelToolsAccess(f.db, sellerId)).max, 2);
  const request = preview(f.orderId, 'unavailable');
  assert.equal((await send(preview(f.orderId, 'two', 'three'))).status, 400);
  const result = await read<ParcelPreview>(request);
  assert.equal(result.rows[1], null);
  assert.equal(
    (await read<ParcelPreview>({ ...request, paper: 'slip' })).rows[0]?.label,
    null,
  );
  const print = { ...request, action: 'print', revision: result.revision };
  const { code } = await issue(f.orderId);
  const inspect = { action: 'scan', code };
  assert.equal((await read<ParcelScan>(inspect)).checked, false);
  const at = Date.now() + 900000;
  await saveControl(f.db, admin, {
    ...settings,
    key: 'parcelCodes',
    starts: at,
    rule: { mode: 'paused', shops: [], checks: [] },
  });
  const pending = await read<ParcelPreview>(request);
  print.revision = pending.revision;
  f.sqlite
    .prepare(`INSERT INTO order_fulfillment_holds (id,order_item_id,reason,source_type,source_id,prevents_preparation,prevents_handoff,started_at,review_due_at)
    VALUES('stop',?,'customer_clarification','packing_change','case',1,1,1,2)`)
    .run(String(f.rows[0].id));
  assert.equal((await send(inspect)).status, 404);
  assert.equal((await send(print)).status, 409);
  assert.equal((await read<ParcelPreview>(request)).rows[0], null);
  f.sqlite.exec(
    "UPDATE order_fulfillment_holds SET ended_at=3 WHERE id='stop'",
  );
  assert.equal((await read<ParcelPreview>(print)).rows[1], null);
  f.setClock(at);
  assert.equal((await send(print)).status, 403);
  assert.equal((await send(inspect)).status, 403);
  assert.equal(
    (await read<ParcelPreview>({ ...request, paper: 'slip' })).rows[0]?.label,
    null,
  );
});

void test('a scheduled printing pause during label or scan recording rolls back the evidence', async (t) => {
  const f = await fixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  state.actor = 'registered-owner';
  const at = Date.now() + 900000;
  await saveControl(f.db, 'reviewer', {
    key: 'packingSlips',
    revision: null,
    currentStart: null,
    starts: at,
    reason: 'Pause all printing for the scheduled check.',
    rule: { mode: 'paused', shops: [], checks: [] },
  });
  let crossing = true;
  f.sqlite.function('reach_pause', () => {
    if (crossing) f.setClock(at);
    return 1;
  });
  f.sqlite.exec(`CREATE TRIGGER pause_during_print AFTER INSERT ON parcel_operation_events
    WHEN NEW.action IN ('shop_label','shop_check') BEGIN SELECT reach_pause(); END`);
  const req = preview(f.orderId);
  const { revision } = await read<ParcelPreview>(req);
  assert.equal((await send({ ...req, action: 'print', revision })).status, 409);
  const events = () => f.sqlite.prepare(
    "SELECT action FROM parcel_operation_events WHERE action IN ('shop_check','shop_label')",
  ).all().map(row => row.action);
  assert.deepEqual(events(), []);
  crossing = false;
  f.setClock(f.releasedAt);
  const { code } = await issue(f.orderId);
  const scan = await read<ParcelScan>({ action: 'scan', code });
  crossing = true;
  assert.equal((await send({ action: 'check', code, confirmed: true, revision: scan.revision })).status, 409);
  assert.deepEqual(events(), ['shop_label']);
});

void test('a pickup receipt needs the current checked parcel, a booked courier and saved weight, and never writes dispatch', async (t) => {
  const f = await commerceOrderFixture();
  t.after(async () => {
    state.db = null;
    await f.dispose();
  });
  state.db = f.database;
  state.actor = 'user-a';
  const { code } = await issue(f.orderId);
  const inspect = { action: 'scan', code };
  const scan = () => read<ParcelScan>(inspect);
  assert.equal((await scan()).handover, null);
  const allowReceipts = () =>
    saveControl(f.database, 'owner', {
      key: 'parcelHandover',
      revision: null,
      currentStart: null,
      starts: null,
      reason: 'Collect pickup evidence in this shop.',
      rule: { mode: 'selected', shops: ['seller-a'], checks: [] },
    });
  // Legacy isolated fixtures omit the optional weight columns. Use the same
  // in-memory shape as the seller's existing packed-weight browser test.
  assert.ok(
    f.sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  if (!(await packedWeightSchemaAvailable(f.database))) {
    await assert.rejects(allowReceipts(), /parcel weight records/);
    f.sqlite.exec(
      await readFile(
        new URL('../drizzle/0168_packed_parcel_weight.sql', import.meta.url),
        'utf8',
      ),
    );
  }
  await allowReceipts();
  assert.equal((await scan()).handover, null);
  const prepare = {
    orderId: f.orderId,
    actorId: 'user-a',
    sellerId: 'seller-a',
    note: 'Packing the selected item.',
    itemIds: [String(f.sqlite.prepare('SELECT id FROM order_items').get()!.id)],
    now: Date.now(),
  };
  await transitionSellerFulfillment(f.database, {
    ...prepare,
    action: 'start_packing',
    requestId: 'start',
  });
  await transitionSellerFulfillment(f.database, {
    ...prepare,
    action: 'ready_for_pickup',
    requestId: 'ready',
    packedParcelWeightGrams: 540,
  });
  assert.equal((await scan()).handover, null);
  await f.operate('assign', {
    method: 'courier',
    courierName: 'Fictional local courier',
    trackingCode: 'PICKUP-TEST-9',
    pickupStart: Date.now() - 60000,
    pickupEnd: Date.now() + 3600000,
  });
  const status = f.sqlite
    .prepare('SELECT status FROM shipping_jobs')
    .get()!.status;
  const opened = await scan();
  assert.equal(opened.handover?.grams, 540);
  assert.doesNotMatch(JSON.stringify(opened), /PICKUP-TEST-9/);
  const record = {
    ...inspect,
    action: 'handover',
    confirmed: true,
    revision: opened.revision,
    tracking: 'PICKUP-TEST-9',
  };
  assert.equal((await send(record)).status, 409);
  await read({
    ...inspect,
    action: 'check',
    revision: opened.revision,
    confirmed: true,
  });
  assert.equal((await send({ ...record, tracking: 'WRONG' })).status, 400);
  assert.equal((await read<ParcelScan>(record)).handover?.recorded, true);
  assert.equal((await read<ParcelScan>(record)).handover?.recorded, true);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM parcel_operation_events WHERE action='shop_handover'",
      )
      .get()!.n,
    1,
  );
  assert.equal(
    f.sqlite.prepare('SELECT status FROM shipping_jobs').get()!.status,
    status,
  );
  assert.equal(
    f.sqlite.prepare('SELECT fulfillment_status FROM order_items').get()!
      .fulfillment_status,
    'ready_for_pickup',
  );
});

void test('a changed parcel rolls back a real two-order print, a repeat print registers each label once', async (t) => {
  const { packingBatchFixture } =
    await import('./helpers/parcel-tools-fixture');
  const f = await packingBatchFixture();
  t.after(async () => {
    state.db = null;
    await f.dispose();
  });
  state.actor = 'user-a';
  state.db = f.database;
  const req = preview(f.orderId, f.secondId);
  const first = await read<ParcelPreview>(req);
  assert.equal(first.rows[1]!.slip.lines[0].quantity, 2);
  const labelCount = () =>
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM parcel_operation_events WHERE action='shop_label'",
      )
      .get()!.n;
  const batch = f.database.batch.bind(f.database);
  f.database.batch = async (statements) => {
    f.database.batch = batch;
    f.sqlite
      .prepare(
        "UPDATE order_items SET fulfillment_status='packing' WHERE order_id=?",
      )
      .run(f.secondId);
    return batch(statements);
  };
  assert.equal(
    (await send({ ...req, action: 'print', revision: first.revision })).status,
    409,
  );
  assert.equal(labelCount(), 0);
  const current = await read<ParcelPreview>(req);
  const print = { ...req, action: 'print', revision: current.revision };
  assert.equal((await send(print)).status, 200);
  assert.equal((await send(print)).status, 200);
  assert.equal(labelCount(), 2);
  await saveControl(f.database, 'owner', {
    key: 'bulkPacking',
    revision: null,
    currentStart: null,
    starts: null,
    reason: 'Print one parcel at a time.',
    rule: { mode: 'off', shops: [], checks: [] },
  });
  assert.equal((await send(print)).status, 403);
  assert.equal((await send(preview(f.orderId))).status, 200);
  await saveControl(f.database, 'owner', {
    key: 'packingSlips',
    revision: null,
    currentStart: null,
    starts: null,
    reason: 'Stop all printing for now.',
    rule: { mode: 'off', shops: [], checks: [] },
  });
  assert.equal((await send(preview(f.orderId))).status, 403);
  assert.equal(
    (await send({ action: 'scan', code: first.rows[0]!.label!.code })).status,
    403,
  );
  assert.equal(labelCount(), 2);
});

void test('a committed physical parcel check has one private command receipt and compatible form evidence', async (t) => {
  const f = await fixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  state.actor = 'registered-owner';
  const { code } = await issue(f.orderId);
  const { captureDatabaseHealthScope } =
    await import('../lib/db/health-context');
  const { runParcelTools } = await import('../lib/orders/parcel-tools');
  const { ingestCommittedFormSaves, readFormHealth } =
    await import('../lib/operations/form-health');
  captureDatabaseHealthScope(f.db, {
    HASTABAZAAR_RUNTIME_ENV: 'test',
    APP_ORIGIN: 'http://localhost:3018',
    HASTABAZAAR_RELEASE_ID: 'parcel-health-test',
    NODE_ENV: 'test',
  });
  const actor = {
    sellerId: 'registered',
    userId: state.actor,
    authSubject: state.actor,
  };
  const { revision } = await runParcelTools(f.db, actor, {
    action: 'scan',
    code,
  });
  const check = () =>
    runParcelTools(f.db, actor, {
      action: 'check',
      code,
      revision,
      confirmed: true,
    });
  await Promise.all([check(), check()]);
  const scope = {
    environment: 'test' as const,
    releaseId: 'parcel-health-test',
    now: Date.now() + 1000,
    formId: 'seller.parcel-evidence',
  };
  assert.equal(await ingestCommittedFormSaves(f.db, scope), 1);
  assert.equal(await ingestCommittedFormSaves(f.db, scope), 0);
  const [health] = await readFormHealth(f.db, 'reviewer', scope);
  assert.equal(health.state, 'healthy');
  assert.ok(!JSON.stringify(health).includes(code));
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action='seller.parcel.checked'",
      )
      .get()!.n,
    1,
  );
});
