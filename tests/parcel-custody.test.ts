import assert from 'node:assert/strict';
import test from 'node:test';
import { custodyFixture } from './helpers/parcel-custody-fixture';
import { post, state } from './helpers/cancellation-fulfillment-fixture';
import { changeCustody, custodyWorkspace } from '../lib/orders/parcel-custody';
import { readDispatchParcels } from '../app/admin/orders/dispatch/read-dispatch';
import { assignDelivery } from '../lib/delivery/repository';
import { sellerPackingSlip } from '../lib/orders/packing-slip';

void test('Super Admin only, off by default, locations, custody holds, exact retries, releases during a pause and unchanged stock', async (t) => {
  const f = await custodyFixture();
  t.after(async () => {
    state.db = null;
    await f.dispose();
  });
  state.db = f.db;
  const { POST } = await import('../app/api/admin/orders/custody/route');
  const send = (body: Record<string, unknown>, intended = state.actor) =>
    POST(post('/api/admin/orders/custody', body, intended));
  const location = {
    action: 'location',
    site: 'North',
    bin: 'A1',
    placeId: null,
    enabled: true,
    expected: null,
    requestId: crypto.randomUUID(),
    confirmed: true,
  };
  await assert.rejects(custodyWorkspace(f.db, 'staff'), /Super Admin/);
  await assert.rejects(changeCustody(f.db, 'staff', location), /Super Admin/);
  state.actor = 'staff';
  assert.equal((await send(location)).status, 403);
  state.actor = 'owner';
  assert.equal((await send(location, 'staff')).status, 403);
  assert.equal((await send({ ...location, confirmed: false })).status, 400);
  const reply = await send(location);
  assert.equal(reply.status, 200, await reply.clone().text());
  assert.match(reply.headers.get('Cache-Control')!, /no-store/);
  assert.equal((await f.read()).active, false);
  assert.deepEqual((await f.read()).ready, []);
  await f.add('South', 'B2');
  await f.setup(true);
  assert.equal((await f.read()).ready.length, 1);
  const stock = () =>
    f.sqlite
      .prepare('SELECT id,inventory_quantity FROM products ORDER BY id')
      .all();
  const before = stock();
  const planned = await f.receive();
  f.sqlite.exec(`CREATE TRIGGER pause_storage AFTER INSERT ON parcel_operation_events
    WHEN NEW.action='storage_receive' AND json_extract(NEW.payload_json,'$.reference')='LATE-01'
    BEGIN
      UPDATE marketplace_settings SET value=json_set(value,'$.rule.mode','paused','$.rule.shops',json('[]'))
        WHERE key='control:warehouseCustody';
    END`);
  await assert.rejects(
    f.store({ ...planned, requestId: crypto.randomUUID(), reference: 'LATE-01' }),
    /changed/,
  );
  assert.equal((await f.read()).current.length, 0);
  const received = await f.store(planned);
  assert.deepEqual(received, await f.store(planned));
  const page = await f.read();
  assert.equal(page.ready.length, 0);
  assert.equal(page.current.length, 1);
  assert.doesNotMatch(
    JSON.stringify(page),
    /customer|phone|address|Kathmandu|buyer|amount|user-a/i,
  );
  assert.equal(page.current[0].receipt, received.id);
  await assert.rejects(
    f.store({
      ...location,
      requestId: crypto.randomUUID(),
      expected: page.revision,
      placeId: page.bins[0].id,
      enabled: false,
    }),
    /Move or release/,
  );
  const target = { orderId: f.orderId, sellerId: 'seller-a' };
  assert.equal((await readDispatchParcels(f.db, target)).length, 0);
  assert.equal(
    await sellerPackingSlip(f.db, f.orderId, {
      userId: 'user-a',
      authSubject: 'user-a',
      sellerId: 'seller-a',
    }),
    null,
  );
  await assert.rejects(
    f.operate('assign', {
      method: 'courier',
      courierName: 'Local courier',
      trackingCode: 'TEST-1',
    }),
    /stored parcel/,
  );
  await assert.rejects(
    assignDelivery(f.db, {
      actorId: 'owner',
      orderId: f.orderId,
      method: 'courier',
      courierName: 'Local courier',
      trackingReference: 'TEST-1',
      now: Date.now(),
    }),
  );
  assert.throws(
    () =>
      f.sqlite
        .prepare(
          "UPDATE shipping_jobs SET status='dispatched' WHERE seller_id='seller-a'",
        )
        .run(),
    /held/,
  );
  const stale = await f.transfer('release');
  const move = await f.transfer('move');
  const moved = await f.store(move);
  assert.equal(moved.from, 'North · A1');
  assert.equal(moved.place, 'South · B2');
  await assert.rejects(f.store(stale), /changed/);
  const current = await f.read();
  await f.setup(false);
  await assert.rejects(
    f.store({
      ...move,
      requestId: crypto.randomUUID(),
      placeId: current.bins[0].id,
      receipt: moved.id,
      expected: current.current[0].revision,
    }),
    /paused/,
  );
  f.sqlite
    .exec(`INSERT INTO order_fulfillment_holds(id,order_item_id,reason,source_type,source_id,prevents_preparation,prevents_handoff,started_at,review_due_at)
   SELECT 'external',id,'safety','safety_review','other',1,1,1,2 FROM order_items WHERE seller_id='seller-a'`);
  const release = await f.transfer('release');
  assert.deepEqual(await f.store(release), await f.store(release));
  const closed = await f.read();
  assert.equal(closed.current.length, 0);
  assert.equal(closed.history.length, 5);
  assert.deepEqual(
    f.sqlite
      .prepare(
        'SELECT source_type FROM order_fulfillment_holds WHERE ended_at IS NULL',
      )
      .all()
      .map((r) => r.source_type),
    ['safety_review'],
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM shipping_jobs WHERE seller_id='seller-a'")
      .get()!.status,
    'pickup_requested',
  );
  assert.deepEqual(stock(), before);
  f.sqlite.exec(
    "UPDATE order_fulfillment_holds SET ended_at=3 WHERE id='external'",
  );
  await f.setup(true);
  assert.equal((await f.read()).ready.length, 1);
  await assert.rejects(
    f.store({ ...planned, requestId: crypto.randomUUID() }),
    /changed/,
  );
  assert.deepEqual(await f.store(planned), received);
  assert.equal((await f.read()).current.length, 0);
});
void test('a courier assignment during check-in wins, and the stale receipt cannot claim the parcel', async (t) => {
  const f = await custodyFixture();
  t.after(() => f.dispose());
  await f.add('North', 'A1');
  await f.setup(true);
  const command = await f.receive();
  const original = f.db.batch.bind(f.db);
  f.db.batch = async (statements) => {
    f.db.batch = original;
    await f.operate('assign', {
      method: 'courier',
      courierName: 'Local courier',
      trackingCode: 'TEST-1',
    });
    return original(statements);
  };
  await assert.rejects(f.store(command), /changed/);
  assert.equal((await f.read()).current.length, 0);
  assert.equal((await f.read()).ready.length, 0);
});
