import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { commandReceipt } from '../lib/workflows/contracts';
import { captureDatabaseHealthScope } from '../lib/db/health-context';
import {
  validateNativeReceipt,
  type NativeReceiptRow,
} from '../lib/operations/native-form-health';
import test from 'node:test';
import { warehouseFixture } from './helpers/warehouse-inventory-fixture';
import { state, post } from './helpers/cancellation-fulfillment-fixture';
import {
  listParcels,
  operateParcel,
  prepareSellerParcels,
} from '../lib/operations/parcels';
import { changeCustody, custodyWorkspace } from '../lib/orders/parcel-custody';
import { warehouseReadiness } from '../lib/orders/warehouse-inventory';

async function book(f: Awaited<ReturnType<typeof warehouseFixture>>) {
  const parcel = (await listParcels(f.db, f.orderId)).find(
    (p) => p.sellerId === 'registered',
  )!;
  return operateParcel(f.db, {
    jobId: parcel.id,
    actorId: 'reviewer',
    action: 'assign',
    version: parcel.version,
    note: 'Fictional courier pickup for this parcel.',
    requestId: crypto.randomUUID(),
    now: f.releasedAt,
    method: 'courier',
    courierName: 'Fictional Courier',
    trackingCode: 'WH-BOOKING-1',
  });
}

void test('Warehouse receipts remove exact shop units once and hold a real paid order until seller readiness and physical release', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  const { POST } = await import('../app/api/admin/orders/inventory/route');
  const request = (body: unknown, actor = state.actor) =>
    POST(post('/api/admin/orders/inventory', body, actor));
  const sample = await f.drill('scanPhoto');
  assert.equal((await request(sample, 'customer')).status, 403);
  assert.equal((await request({ ...sample, printerCode: 'BAD' })).status, 409);
  const res = await request(sample);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await f.read()).live, false);
  for (const action of ['handoff', 'track', 'back'] as const) {
    const saved = await request(await f.drill(action));
    assert.equal(saved.status, 200, await saved.clone().text());
  }
  await f.setup('warehouseCustody');
  await f.setup('warehouseInventory');
  const stock = () =>
    f.sqlite
      .prepare(
        "SELECT available,reserved FROM offer_stock WHERE offer_id='medium'",
      )
      .get()!;
  const before = stock(),
    entry = await f.receive();
  await assert.rejects(f.send({ ...entry, quantity: 9999 }), /changed/);
  await assert.rejects(f.send({ ...entry, confirmed: false }), /Check/);
  const received = await f.send(entry);
  assert.deepEqual(received, await f.send(entry));
  await assert.rejects(f.send({ ...entry, quantity: 2 }), /changed/);
  await assert.rejects(
    f.send({ ...entry, requestId: crypto.randomUUID() }),
    /already/,
  );
  assert.equal(stock().available, Number(before.available) - 1);
  assert.equal(stock().reserved, before.reserved);
  const page = await f.read(),
    bins = page.bins;
  await assert.rejects(
    changeCustody(f.db, 'reviewer', {
      action: 'location',
      requestId: crypto.randomUUID(),
      expected: (await custodyWorkspace(f.db, 'reviewer')).revision,
      confirmed: true,
      site: 'North',
      bin: 'A1',
      placeId: bins[0].id,
      enabled: false,
    }),
    /stock/,
  );
  await assert.rejects(f.step('stock', { placeId: bins[1].id }), /changed/);
  await f.step('check');
  await f.step('stock', { placeId: bins[1].id });
  await f.step('move', { placeId: bins[0].id });
  await f.step('fee', { amountPaisa: 1250 });
  assert.equal((await f.read()).current[0].orders.length, 0);
  await prepareSellerParcels(f.db, {
    orderId: f.orderId,
    actorId: 'reviewer',
    requestId: 'stock-prepare',
    now: f.releasedAt,
  });
  await f.prepare('start_packing');
  const line = (await f.read()).current[0].orders[0];
  assert.equal(line?.itemId, f.rows[0].id);
  await assert.rejects(f.step('pick', { itemId: 'other' }), /changed/);
  await f.step('pick', { itemId: line.itemId });
  await assert.rejects(book(f), /stored parcel/);
  await f.step('pack');
  await assert.rejects(f.step('release'), /changed/);
  await f.prepare('ready_for_pickup');
  const updateCount = f.sqlite.prepare(
    "UPDATE seller_parcel_weights SET item_count=? WHERE seller_id='registered'",
  );
  assert.equal(updateCount.run(2).changes, 1);
  assert.ok(!(await f.read()).current[0].actions.includes('release'));
  await assert.rejects(f.step('release'), /changed/);
  updateCount.run(1);
  const holds = () =>
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM order_fulfillment_holds WHERE source_type='warehouse_inventory' AND ended_at IS NULL",
      )
      .get()!.n;
  assert.equal(holds(), 1);
  assert.equal((await custodyWorkspace(f.db, 'reviewer')).ready.length, 0);
  await f.send(await f.drill('problem'));
  assert.equal((await warehouseReadiness(f.db)).ready, false);
  assert.equal(holds(), 1);
  assert.ok((await f.read()).current[0].actions.includes('release'));
  await f.setup('warehouseInventory', false);
  await assert.rejects(f.step('move', { placeId: bins[1].id }), /paused/);
  await f.step('release');
  assert.equal(holds(), 0);
  const cleared = await custodyWorkspace(f.db, 'reviewer');
  assert.equal(cleared.ready.length, 1);
  await changeCustody(f.db, 'reviewer', {
    action: 'receive',
    requestId: crypto.randomUUID(),
    expected: cleared.ready[0].revision,
    confirmed: true,
    jobId: cleared.ready[0].jobId,
    placeId: bins[1].id,
    reference: 'SEALED-1',
    receipt: null,
  });
  assert.equal((await custodyWorkspace(f.db, 'reviewer')).current.length, 1);
  assert.equal((await f.read()).current.length, 0);
  assert.equal(stock().available, Number(before.available) - 1);
  assert.equal(stock().reserved, before.reserved);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM offer_stock_events WHERE kind='warehouse_receive'",
      )
      .get()!.n,
    1,
  );
});

void test('Readiness requires a matching drill, an open bin and an unexpired check at activation and commit', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  await f.setup('warehouseCustody');
  const readiness = () => warehouseReadiness(f.db);
  assert.equal((await readiness()).ready, false);
  for (const bin of (await f.read()).bins) {
    await changeCustody(f.db, 'reviewer', {
      action: 'location',
      requestId: crypto.randomUUID(),
      expected: (await custodyWorkspace(f.db, 'reviewer')).revision,
      confirmed: true,
      placeId: bin.id,
      site: bin.site,
      bin: bin.bin,
      enabled: false,
    });
  }
  const check = await f.station();
  assert.equal((await readiness()).checked, true);
  assert.equal((await readiness()).openBins, 0);
  await assert.rejects(f.setup('warehouseInventory'), /warehouse|sample|bin/i);
  await changeCustody(f.db, 'reviewer', {
    action: 'location',
    requestId: crypto.randomUUID(),
    expected: (await custodyWorkspace(f.db, 'reviewer')).revision,
    confirmed: true,
    placeId: null,
    site: 'East',
    bin: 'C3',
    enabled: true,
  });
  const proof = await readiness();
  assert.equal(proof.ready, true);
  assert.equal(proof.weightsReady, true);
  assert.equal((await warehouseReadiness(f.db, proof.expires!)).checked, false);
  await assert.rejects(
    f.setup(
      'warehouseInventory',
      true,
      Math.ceil(proof.expires! / 60000) * 60000,
    ),
    /sample|time/i,
  );
  await f.setup('warehouseInventory');
  const stale = await f.receive();
  await f.send(await f.drill('scanReader'));
  await assert.rejects(
    f.send({
      ...(await f.drill('handoff')),
      reference: check.station!.reference.toLowerCase(),
    }),
    /changed|receipt/i,
  );
  for (const next of ['handoff', 'track', 'back'] as const)
    await f.send(await f.drill(next));
  await assert.rejects(f.send(stale), /changed/);
  await assert.rejects(f.db.batch(proof.guards()));
  const overwrite = f.sqlite.prepare(
    "UPDATE marketplace_settings SET value=? WHERE `key`='storage:station'",
  );
  overwrite.run(JSON.stringify(check.station));
  assert.equal((await readiness()).ready, false);
  overwrite.run(
    JSON.stringify({ ...check.station, expires: proof.expires! + 86400000 }),
  );
  assert.equal((await f.read()).offers.length, 0);
  overwrite.run('damaged');
  assert.equal((await readiness()).checked, false);
  await f.station();
  const fresh = await readiness();
  assert.equal(fresh.ready, true);
  const action = await f.receive();
  f.sqlite.function('expire_station', () => {
    f.setClock(fresh.expires!);
    return 1;
  });
  f.sqlite.exec(`CREATE TRIGGER expire_during_intake AFTER INSERT ON offer_stock_events
    WHEN NEW.kind='warehouse_receive' BEGIN SELECT expire_station(); END`);
  const available = () => f.sqlite.prepare(
    "SELECT available FROM offer_stock WHERE offer_id='medium'",
  ).get()!.available;
  const before = available();
  await assert.rejects(f.send(action), /changed/);
  assert.equal(available(), before);
  await assert.rejects(f.db.batch(fresh.guards()));
  await assert.rejects(f.send(action), /printer/);
  assert.equal((await f.read()).current.length, 0);
});

void test('An existing manual courier booking excludes a line even on a stale pick form', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  await f.station();
  await f.setup('warehouseCustody');
  await f.setup('warehouseInventory');
  await f.send(await f.receive());
  await f.step('check');
  await f.step('stock', { placeId: (await f.read()).bins[0].id });
  await prepareSellerParcels(f.db, {
    orderId: f.orderId,
    actorId: 'reviewer',
    requestId: 'stock-prepare',
    now: f.releasedAt,
  });
  await f.prepare('start_packing');
  const lot = (await f.read()).current[0];
  assert.equal(lot.orders.length, 1);
  const stale = f.payload('pick', lot.revision, {
    lotId: lot.lotId,
    itemId: lot.orders[0].itemId,
  });
  await book(f);
  assert.equal((await f.read()).current[0].orders.length, 0);
  await assert.rejects(f.send(stale), /changed/);
  await f.step('return');
  assert.equal((await f.read()).current.length, 0);
});

void test('Without parcel weight storage a lot can be returned but not picked', async (t) => {
  const f = await warehouseFixture({ weights: false });
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  assert.equal((await warehouseReadiness(f.db)).weightsReady, false);
  await f.station();
  await f.setup('warehouseCustody');
  await f.setup('warehouseInventory');
  await f.send(await f.receive());
  await f.step('check');
  await f.step('stock', { placeId: (await f.read()).bins[0].id });
  await f.prepare('start_packing');
  assert.equal((await f.read()).current[0].orders.length, 0);
  await assert.rejects(f.step('pick', { itemId: f.rows[0].id }), /weights/);
  await f.step('return');
});

void test('Stock uses the current control and parent, checks the printer age, and keeps exact counts after a loss or return', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  await f.setup('warehouseCustody');
  await assert.rejects(
    f.setup('warehouseInventory'),
    /printer|warehouse|bin|sample/i,
  );
  assert.equal((await f.read()).offers.length, 0);
  await f.station();
  await f.setup('warehouseInventory');
  const stale = await f.receive();
  await f.setup('warehouseCustody', false);
  assert.equal((await f.read()).offers.length, 0);
  await assert.rejects(f.send(stale), /paused/);
  await f.setup('warehouseCustody');
  const cutover = Math.ceil((Date.now() + 900000) / 60000) * 60000;
  await f.setup('warehouseInventory', false, cutover);
  f.setClock(cutover);
  await assert.rejects(f.send(stale), /paused/);
  f.setClock(f.releasedAt);
  const directory = await custodyWorkspace(f.db, 'reviewer');
  await changeCustody(f.db, 'reviewer', {
    action: 'location',
    requestId: crypto.randomUUID(),
    expected: directory.revision,
    confirmed: true,
    placeId: directory.bins[0].id,
    site: 'North',
    bin: 'A2',
    enabled: true,
  });
  await assert.rejects(f.send(stale), /changed/);
  const fresh = await f.receive(2);
  await f.send(fresh);
  await assert.rejects(
    f.send({ ...stale, requestId: crypto.randomUUID() }),
    /changed/,
  );
  const bin = (await f.read()).bins[0];
  await f.step('check');
  await f.step('stock', { placeId: bin.id });
  await f.prepare('start_packing');
  await assert.rejects(
    f.step('pick', { itemId: String(f.rows[0].id) }),
    /changed/,
  );
  const stock = f.sqlite
    .prepare(
      "SELECT available,reserved FROM offer_stock WHERE offer_id='medium'",
    )
    .get();
  const current = await f.read();
  assert.ok(current.station);
  f.setClock(current.station.expires);
  assert.equal((await f.read()).checked, false);
  await f.step('return');
  assert.equal((await f.read()).current.length, 0);
  assert.deepEqual(
    f.sqlite
      .prepare(
        "SELECT available,reserved FROM offer_stock WHERE offer_id='medium'",
      )
      .get(),
    stock,
  );
});

void test('A loss keeps a picked order on hold until owner takeover, with no automatic restock or charge', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  await f.setup('warehouseCustody');
  await f.station();
  await f.setup('warehouseInventory');
  await f.send(await f.receive());
  await f.step('check');
  const { bins } = await f.read();
  await f.step('stock', { placeId: bins[0].id });
  await f.prepare('start_packing');
  await f.step('pick', { itemId: String(f.rows[0].id) });
  const hold = () =>
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM order_fulfillment_holds WHERE source_type='warehouse_inventory' AND ended_at IS NULL",
      )
      .get()!.n;
  const stock = () =>
    f.sqlite
      .prepare(
        "SELECT available,reserved FROM offer_stock WHERE offer_id='medium'",
      )
      .get();
  const prior = stock();
  const restore = f.sqlite.prepare(
    "UPDATE marketplace_settings SET value=? WHERE `key` LIKE 'storage:lot:%'",
  );
  const recorded = () =>
    String(
      f.sqlite
        .prepare(
          "SELECT value FROM marketplace_settings WHERE `key` LIKE 'storage:lot:%'",
        )
        .get()!.value,
    );
  const picked = recorded();
  await f.step('loss');
  const lost = recorded();
  restore.run(picked);
  await assert.rejects(f.step('pack'), /last receipt/);
  restore.run(lost);
  assert.equal(hold(), 1);
  assert.deepEqual((await f.read()).current[0].actions, ['return', 'fee']);
  await assert.rejects(f.step('release'), /changed/);
  await f.setup('warehouseInventory', false);
  await f.step('fee', { amountPaisa: 2400 });
  assert.equal(
    (await f.read()).history.find((row) => row.action === 'fee')?.amountPaisa,
    2400,
  );
  await f.step('return');
  assert.equal(hold(), 0);
  assert.deepEqual(stock(), prior);
  assert.equal((await f.read()).current.length, 0);
});

void test('Made-to-order items never enter standard shelves or stock picking', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  await f.setup('warehouseCustody');
  await f.station();
  await f.setup('warehouseInventory');
  const receipt = await f.receive();
  f.sqlite
    .prepare('UPDATE products SET made_to_order=1 WHERE id=?')
    .run(f.productId);
  assert.equal((await f.read()).offers.length, 0);
  await assert.rejects(f.send(receipt), /changed/);
  f.sqlite
    .prepare('UPDATE products SET made_to_order=0 WHERE id=?')
    .run(f.productId);
  await f.send(receipt);
  await f.step('check');
  await f.step('stock', { placeId: (await f.read()).bins[0].id });
  await f.prepare('start_packing');
  f.sqlite
    .prepare('UPDATE order_items SET made_to_order_snapshot=1 WHERE id=?')
    .run(f.rows[0].id);
  assert.equal((await f.read()).current[0].orders.length, 0);
  await assert.rejects(
    f.step('pick', { itemId: String(f.rows[0].id) }),
    /changed/,
  );
});

void test('Four operator steps require current receipts, stop on failure and never unblock by replay or schedule', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  const { POST } = await import('../app/api/admin/orders/inventory/route');
  const request = async (body: unknown, status = 200) => {
    const res = await POST(
      post('/api/admin/orders/inventory', body, state.actor),
    );
    assert.equal(res.status, status, await res.clone().text());
    return res.json();
  };
  const status = () => warehouseReadiness(f.db);
  await f.setup('warehouseCustody');
  const scan = await f.drill('scanReader');
  await request({ ...scan, confirmed: false }, 400);
  await request({ ...scan, reference: 'EXTRA' }, 400);
  await request(await f.drill('back'), 409);
  await request(await f.drill('handoff'), 409);
  const midnight =
    (Math.floor((f.releasedAt + 20700000) / 86400000) + 1) * 86400000 -
    20700000;
  f.setClock(midnight);
  await request(scan, 409);
  const fresh = await f.drill('scanReader');
  const first = await request(fresh);
  assert.deepEqual(await request(fresh), first);
  await request({ ...fresh, requestId: crypto.randomUUID() }, 409);
  assert.equal((await status()).stage, 'scanned');
  assert.equal((await status()).due, midnight + 30 * 86400000);
  assert.equal((await status()).checked, false);
  await assert.rejects(f.setup('warehouseInventory'), /warehouse|sample/i);
  await request(await f.drill('track'), 409);
  const handoff = await f.drill('handoff');
  await request({ ...handoff, confirmed: false }, 400);
  await request(handoff);
  assert.equal((await status()).stage, 'handed');
  await request({ ...handoff, requestId: crypto.randomUUID() }, 409);
  await request(await f.drill('back'), 409);
  const tracking = await f.drill('track');
  await request({ ...tracking, confirmed: false }, 400);
  await request(tracking);
  assert.equal((await status()).stage, 'tracked');
  assert.equal((await status()).checked, false);
  const back = await f.drill('back');
  assert.ok('reference' in tracking && 'reference' in back);
  await request({ ...back, confirmed: false }, 400);
  f.setClock(midnight + 86400000);
  const result = await request(back);
  const pass = await status();
  assert.equal(pass.verification, 'operator');
  assert.equal(pass.due, null);
  assert.equal(pass.stage, 'none');
  assert.equal(pass.expires, midnight + 30 * 86400000);
  assert.doesNotMatch(JSON.stringify(pass), /WH-|Fictional|TEST-/);
  await f.setup('warehouseInventory');
  await f.send(await f.receive());
  await request(await f.drill('scanPhoto'));
  assert.equal((await status()).expires, pass.expires);
  assert.equal((await status()).ready, true);
  assert.equal((await status()).due, midnight + 31 * 86400000);
  await request(await f.drill('handoff'));
  await request(
    { ...(await f.drill('track')), reference: tracking.reference },
    409,
  );
  await request(await f.drill('track'));
  await request({ ...(await f.drill('back')), reference: back.reference }, 409);
  const stale = await f.receive();
  const oldReturn = await f.drill('back');
  const beforeProblem = await status();
  await f.setup('warehouseInventory', false);
  const scheduled = midnight + 2 * 86400000;
  await f.setup('warehouseInventory', true, scheduled);
  const fail = await f.drill('problem');
  await request({ ...fail, confirmed: false }, 400);
  const stopped = await request(fail);
  assert.deepEqual(await request(fail), stopped);
  assert.equal((await status()).stage, 'problem');
  assert.equal((await status()).ready, false);
  assert.equal((await status()).verification, 'none');
  assert.equal((await status()).due, null);
  await assert.rejects(f.db.batch(beforeProblem.guards()));
  assert.deepEqual(await request(back), result);
  await request(oldReturn, 409);
  f.setClock(scheduled);
  await assert.rejects(f.setup('warehouseInventory'), /warehouse|sample/i);
  assert.equal((await f.read()).offers.length, 0);
  await request(stale, 409);
  await f.step('return');
  assert.equal((await f.read()).current.length, 0);
  await request(await f.drill('scanPhoto'));
  assert.equal((await status()).checked, false);
  await request(await f.drill('handoff'));
  await request(await f.drill('track'));
  const expired = await f.drill('back');
  f.setClock((await status()).due!);
  await request(expired, 409);
  assert.equal((await status()).stage, 'none');
  assert.equal((await status()).due, null);
  assert.equal((await status()).ready, false);
  await f.station();
  assert.equal((await status()).ready, true);
  assert.ok((await f.read()).offers.length);
});

void test('Earlier verified check keeps its own expiry during renewal. The old command can only replay and health omits private values', async (t) => {
  const f = await warehouseFixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  // Reproduce the earlier persisted shape in the isolated database only.
  const { sample } = await f.read();
  const old = f.payload('test', sample.revision, {
    printerCode: sample.code,
    courierName: 'Fictional Courier',
  });
  const id = 'wh:' + old.requestId;
  const at = f.releasedAt,
    expires = at + 30 * 86400000;
  const courierName = 'Fictional Courier',
    reference = old.reference;
  const station = { revision: id, at, expires, courierName, reference };
  const saved = {
    id,
    action: 'test',
    reference,
    note: old.note,
    from: null,
    to: null,
    lot: null,
    station,
    amountPaisa: null,
  };
  const key =
    'storage:drill:' +
    createHash('sha256')
      .update(
        JSON.stringify([courierName.toUpperCase(), reference.toUpperCase()]),
      )
      .digest('hex')
      .slice(0, 32);
  const prior = await commandReceipt(
    f.db,
    {
      actorId: 'reviewer',
      now: at,
      requestId: id,
      expectedRevision: old.expected,
    },
    {
      action: 'warehouse.inventory',
      subjectType: 'warehouse_inventory',
      subjectId: 'station',
    },
    old,
  );
  assert.ok(!prior.replayed);
  await f.db.batch([
    ...[
      ['storage:station', station],
      [key, { id }],
    ].map(([k, v]) =>
      f.db
        .prepare(
          "INSERT INTO marketplace_settings(`key`,value,updated_by,updated_at) VALUES(?,?,'reviewer',?)",
        )
        .bind(k, JSON.stringify(v), at),
    ),
    f.db
      .prepare(
        "INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,next_json,request_id,created_at) VALUES(?,'reviewer','warehouse.inventory.saved','warehouse_inventory','station',?,?,?)",
      )
      .bind(id, JSON.stringify(saved), id, at),
    prior.insert(saved),
  ]);
  const status = () => warehouseReadiness(f.db);
  assert.equal((await status()).verification, 'earlier');
  assert.equal((await status()).checked, true);
  assert.deepEqual(await f.send(old), saved);
  await assert.rejects(
    f.send({ ...old, requestId: crypto.randomUUID() }),
    /four steps/,
  );
  captureDatabaseHealthScope(f.db, {
    HASTABAZAAR_RUNTIME_ENV: 'test',
    APP_ORIGIN: 'http://localhost:3018',
    HASTABAZAAR_RELEASE_ID: 'warehouse-health',
    NODE_ENV: 'test',
  });
  f.setClock(at + 86400000);
  await f.send(await f.drill('scanPhoto'));
  await f.send(await f.drill('handoff'));
  const pending = await status();
  assert.equal(pending.verification, 'earlier');
  assert.equal(pending.ready, true);
  assert.equal(pending.expires, expires);
  assert.equal(pending.due, expires + 86400000);
  assert.equal((await warehouseReadiness(f.db, expires)).ready, false);
  f.setClock(expires);
  assert.equal((await status()).checked, false);
  assert.equal((await status()).stage, 'handed');
  await assert.rejects(f.db.batch(pending.guards()));
  await f.send(await f.drill('track'));
  await f.send(await f.drill('back'));
  assert.equal((await status()).verification, 'operator');
  assert.equal((await status()).expires, expires + 86400000);
  const rows = f.sqlite
    .prepare(
      "SELECT id,action,subject_type subjectType,subject_id subjectId,actor_id actorId,request_id requestId,command_result_json result,next_json metadata,created_at observedAt,command_key commandKey,command_digest commandDigest FROM audit_logs WHERE action='warehouse.inventory' AND request_id<>?",
    )
    .all(id) as unknown as NativeReceiptRow[];
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(
      (await validateNativeReceipt(f.db, row, 'test', 'warehouse-health'))
        ?.formId,
      'staff.warehouse-inventory',
    );
    assert.doesNotMatch(row.metadata, /WH-|TEST-|Fictional/);
  }
});
