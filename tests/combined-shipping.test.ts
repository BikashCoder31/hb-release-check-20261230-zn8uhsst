import assert from 'node:assert/strict';
import test from 'node:test';
import { state, post } from './helpers/cancellation-fulfillment-fixture';
import {
  changeCombinedShipping,
  combinedCourierCount,
} from '../lib/orders/combined-shipping';
import { saveDeliveryPartner } from '../lib/delivery/partners';
import { readCustomerOrderParcels } from '../lib/orders/customer-parcels';
import {
  cancellationPreview,
  cancelSelectedParcels,
} from '../lib/cancellation/repository';
import { combinedFixture } from './helpers/combined-shipping-fixture';
import {
  customerParcel,
  listAdminOrderParcels,
  listParcels,
  operateParcel,
} from '../lib/operations/parcels';
import {
  missedDeliveryTemplate,
  parcelProblemTemplate,
} from '../lib/operations/courier-email-notices';
import { findOrderTracking } from '../lib/db/repositories/order-tracking';

void test('one Super Admin saves, approves and dispatches one prepaid order with two shops and separate receipts', async (t) => {
  const f = await combinedFixture(true, { solo: true });
  t.after(async () => f.dispose());
  assert.equal(
    f.sqlite
      .prepare("SELECT COUNT(*) n FROM user_roles WHERE role='super_admin'")
      .get()!.n,
    1,
  );
  assert.equal((await f.desk()).active, false);
  assert.equal(await combinedCourierCount(f.db), 1);
  await f.enable(true);
  const desk = await f.desk();
  assert.equal(desk.rows.length, 1);
  const totals = () =>
    f.sqlite
      .prepare(
        'SELECT delivery_charge_paisa,grand_total_paisa,payment_status FROM orders',
      )
      .get();
  const before = totals();
  const documents = () =>
    f.sqlite
      .prepare(
        "SELECT id,snapshot_json FROM order_documents WHERE kind IN ('order_statement','payment_receipt') ORDER BY id",
      )
      .all();
  const original = documents();
  const request = await f.command('propose');
  const result = await f.send(request);
  assert.deepEqual(await f.send(request), result);
  const approval = await f.command('approve');
  await assert.rejects(f.act('book'), { status: 409 });
  await assert.rejects(f.send({ ...approval, confirmed: false }), {
    status: 400,
  });
  await assert.rejects(f.send({ ...approval, reviewer: 'reviewer' }), {
    status: 400,
  });
  await assert.rejects(f.send(approval, 'staff'), { status: 403 });
  const approved = await f.send(approval);
  assert.equal(approved.maker, 'owner');
  assert.equal(approved.reviewer, 'owner');
  assert.deepEqual(await f.send(approval), approved);
  await assert.rejects(
    f.send({ ...approval, requestId: crypto.randomUUID() }),
    { status: 409 },
  );
  const release = await f.transfer('release');
  await assert.rejects(f.store(release), /Cancel the approved plan/);
  const pickup = await f.command('book');
  await assert.rejects(f.send({ ...pickup, quotePaisa: 1 }), { status: 400 });
  await assert.rejects(
    f.send({ ...pickup, jobIds: [pickup.jobIds[0], pickup.jobIds[0]] }),
    { status: 409 },
  );
  const handover = await f.send(pickup);
  assert.deepEqual(await f.send(pickup), handover);
  assert.deepEqual(
    (await f.desk()).history.map(({ action, by, id }) => [action, by, id]),
    [
      ['book', 'owner', handover.id],
      ['approve', 'owner', approved.id],
      ['propose', 'owner', result.id],
    ],
  );
  const parcels = async () =>
    (await listParcels(f.db, f.orderId)).map((p) => customerParcel(p));
  assert.equal((await parcels()).length, 2);
  assert.ok(
    (await parcels()).every(
      (p) =>
        p.trackingCode === 'ONE-1234' &&
        p.trackingUrl === 'https://track.example.test/ONE-1234' &&
        p.status === 'dispatched',
    ),
  );
  assert.equal((await f.read()).current.length, 0);
  await assert.rejects(
    f.send({ ...pickup, trackingCode: 'OTHER-ONE' }),
    /changed/,
  );
  await assert.rejects(
    f.send({ ...pickup, requestId: crypto.randomUUID() }),
    /changed/,
  );
  await assert.rejects(
    f.operate('assign', {
      method: 'courier',
      courierName: 'Different courier',
      trackingCode: 'TWO-TRACK',
    }),
    /Combined shipping/,
  );
  await assert.rejects(f.operate('deliver'), /Combined shipping/);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) n FROM parcel_operation_events WHERE action='combined_book'",
      )
      .get()?.n,
    1,
  );
  const buyer = (await readCustomerOrderParcels(f.db, [f.orderId])).get(
    f.orderId,
  )!;
  assert.equal(buyer.length, 2);
  assert.ok(
    buyer.every(
      (p) =>
        p.trackingReference === handover.trackingCode &&
        p.combinedShipping === true,
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(buyer),
    /quotePaisa|Staff note|SEAL-20|North warehouse/,
  );
  await f.enable(false);
  await f.enable(false, 'warehouseCustody');
  assert.deepEqual(await f.send(pickup), handover);
  const missed = await f.command('fail');
  const failed = await f.send(missed);
  assert.deepEqual(await f.send(missed), failed);
  assert.equal(failed.failureReason, 'not_reached');
  assert.ok(
    (await readCustomerOrderParcels(f.db, [f.orderId]))
      .get(f.orderId)!
      .every(
        (p) =>
          p.status === 'delivery_failed' && p.failureReason === 'not_reached',
      ),
  );
  for (const template of [missedDeliveryTemplate, parcelProblemTemplate]) {
    const messages = f.sqlite
      .prepare(`SELECT recipient_user_id,channel,COUNT(*) AS n FROM notification_messages
      WHERE template_key=? GROUP BY recipient_user_id,channel`)
      .all(template);
    assert.ok(messages.length > 0 && messages.every((m) => m.n === 1));
  }
  const retry = await f.command('retry');
  const resent = await f.send(retry);
  assert.equal(resent.failureReason, undefined);
  assert.deepEqual(await f.send(retry), resent);
  await assert.rejects(f.send({ ...missed, requestId: crypto.randomUUID() }), {
    status: 409,
  });
  assert.ok(
    (await readCustomerOrderParcels(f.db, [f.orderId]))
      .get(f.orderId)!
      .every((p) => p.status === 'dispatched' && p.failureReason === null),
  );
  await f.act('deliver');
  assert.equal((await f.desk()).rows.length, 0);
  assert.ok((await parcels()).every((p) => p.status === 'delivered'));
  assert.deepEqual(totals(), before);
  const issued = documents();
  assert.deepEqual(
    issued.filter((row) => original.some((p) => p.id === row.id)),
    original,
  );
  const receipt = f.sqlite
    .prepare(
      "SELECT snapshot_json FROM order_documents WHERE kind='payment_receipt'",
    )
    .get();
  assert.equal(
    JSON.parse(String(receipt!.snapshot_json)).documentTitle,
    'Receipt',
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT COUNT(*) n FROM seller_ledger_entries WHERE type='sale'")
      .get()?.n,
    2,
  );
  assert.equal(
    f.sqlite.prepare('SELECT COUNT(*) n FROM parcel_courier_costs').get()?.n,
    0,
  );
});

void test('a different Super Admin may review a quote, with current eligibility checked through pickup', async (t) => {
  const f = await combinedFixture();
  t.after(async () => f.dispose());
  await f.enable(true);
  await f.act('propose');
  const approval = await f.command('approve', 'reviewer');
  for (const user of ['user-a', 'checkout-buyer']) {
    f.sqlite
      .prepare(
        "INSERT INTO user_roles(user_id,role,assigned_at) VALUES (?,'super_admin',1)",
      )
      .run(user);
    await assert.rejects(f.send(approval, user), { status: 409 });
  }
  const demote = {
    prepare: f.db.prepare.bind(f.db),
    batch: async (statements: D1PreparedStatement[]) => {
      f.sqlite.exec("UPDATE users SET status='suspended' WHERE id='reviewer'");
      return f.db.batch(statements);
    },
  } as D1Database;
  await assert.rejects(changeCombinedShipping(demote, 'reviewer', approval), {
    status: 409,
  });
  assert.equal((await f.desk()).rows[0].stage, 'propose');
  f.sqlite.exec("UPDATE users SET status='active' WHERE id='reviewer'");
  const approved = await f.send(approval, 'reviewer');
  assert.equal(approved.maker, 'owner');
  assert.equal(approved.reviewer, 'reviewer');
  const pickup = await f.command('book');
  await assert.rejects(changeCombinedShipping(demote, 'owner', pickup), {
    status: 409,
  });
  assert.equal((await f.read()).current.length, 2);
  await assert.rejects(f.send(pickup), { status: 403 });
  f.sqlite.exec("UPDATE users SET status='active' WHERE id='reviewer'");
  assert.equal((await f.send(pickup)).reviewer, 'reviewer');
});

void test('seller cash on delivery orders never enter combined shipping', async (t) => {
  const f = await combinedFixture(false);
  t.after(async () => f.dispose());
  await f.enable(true);
  assert.equal((await f.read()).current.length, 2);
  assert.equal((await f.desk()).rows.length, 0);
});
void test('direct requests require the correct signed-in Super Admin, both shops, full weights, a valid manual partner and the current warehouse site', async (t) => {
  const f = await combinedFixture();
  t.after(async () => {
    state.db = null;
    await f.dispose();
  });
  await f.enable(true);
  const input = await f.command('propose');
  const { POST } =
    await import('../app/api/admin/orders/combined-shipping/route');
  const send = (body: unknown, actor = 'owner') =>
    POST(post('/api/admin/orders/combined-shipping', body, actor));
  state.db = f.db;
  state.actor = 'staff';
  assert.equal((await send(input, 'staff')).status, 403);
  state.actor = 'owner';
  assert.equal((await send(input, 'staff')).status, 403);
  await assert.rejects(f.send(input, 'staff'), { status: 403 });
  for (const delta of [
    { weightGrams: 819 },
    { weightGrams: 30001 },
    { quotePaisa: 0 },
    { quotePaisa: 29.5 },
    { confirmed: false },
    { partnerId: 'made-up' },
    { reason: 'short' },
    { trackingCode: 'late' },
  ])
    assert.equal((await send({ ...input, ...delta })).status, 400);
  await f.setup(true);
  assert.equal((await f.desk()).rows.length, 0);
  assert.equal((await send(input)).status, 409);
  await f.enable(true, 'warehouseCustody');
  await f.add('Another site', 'A2');
  const firstMove = await f.transfer('move');
  await f.store({
    ...firstMove,
    placeId: (await f.read()).bins.find((bin) => bin.site === 'Another site')!
      .id,
  });
  assert.equal((await f.desk()).rows.length, 0);
  assert.equal((await send(input)).status, 409);
  const moved = (await f.read()).current.find(
    (p) => p.jobId === firstMove.jobId,
  )!;
  await f.store({
    ...(await f.transfer('move')),
    jobId: moved.jobId,
    receipt: moved.receipt,
    expected: moved.revision,
    placeId: (await f.read()).bins.find(
      (bin) => bin.site === 'North warehouse',
    )!.id,
  });
  assert.equal((await send(input)).status, 409);
  const proposal = await f.command('propose');
  const response = await send(proposal);
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get('cache-control')!, /no-store/);
  const approve = await f.command('approve', 'reviewer');
  await saveDeliveryPartner(f.db, 'owner', {
    ...f.partner,
    status: 'not_in_use',
    expectedRevision: 1,
    requestId: 'stop-hand',
  });
  assert.equal(await combinedCourierCount(f.db), 0);
  const { environmentIssue } =
    await import('../lib/control-centre/operational-setup');
  assert.match(
    (await environmentIssue(f.db, {}, 'combinedShipping')) ?? '',
    /manual courier/,
  );
  await assert.rejects(f.send(approve, 'reviewer'), /active courier/);
  await f.act('cancel');
  assert.equal((await f.read()).current.length, 2);
});
void test('unchanged address and weight are required at approval and in the pickup transaction. A failed second parcel rolls back releases, tracking and stock', async (t) => {
  const f = await combinedFixture();
  t.after(async () => f.dispose());
  await f.enable(true);
  await f.act('propose');
  const approve = await f.command('approve', 'reviewer');
  const address = f.sqlite
    .prepare('SELECT shipping_address_json a FROM orders')
    .get()!.a;
  f.sqlite
    .prepare(
      "UPDATE orders SET shipping_address_json=json_set(shipping_address_json,'$.locality','Test ward 2')",
    )
    .run();
  await assert.rejects(f.send(approve, 'reviewer'), /storage receipts/);
  f.sqlite.prepare('UPDATE orders SET shipping_address_json=?').run(address);
  await f.send(approve, 'reviewer');
  const input = await f.command('book');
  const race = {
    prepare: f.db.prepare.bind(f.db),
    batch: async (batch: D1PreparedStatement[]) => {
      f.sqlite
        .prepare(
          "UPDATE seller_parcel_weights SET weight_grams=600 WHERE seller_id='seller-b'",
        )
        .run();
      return f.db.batch(batch);
    },
  } as D1Database;
  await assert.rejects(changeCombinedShipping(race, 'owner', input), {
    status: 409,
  });
  f.sqlite
    .prepare(
      "UPDATE seller_parcel_weights SET weight_grams=410 WHERE seller_id='seller-b'",
    )
    .run();
  // A late pause of either shop's storage must undo both custody releases.
  f.sqlite
    .exec(`CREATE TRIGGER pause_pair AFTER INSERT ON parcel_operation_events
    WHEN NEW.action='combined_book' AND json_extract(NEW.payload_json,'$.trackingCode')='LATE-01'
    BEGIN
      UPDATE marketplace_settings SET value=json_set(value,'$.rule.mode','paused')
        WHERE key='control:warehouseCustody';
    END`);
  await assert.rejects(
    f.send({
      ...input,
      requestId: crypto.randomUUID(),
      trackingCode: 'LATE-01',
    }),
    { status: 409 },
  );
  assert.equal((await f.read()).current.length, 2);
  f.sqlite.exec(
    `CREATE TRIGGER reject_second BEFORE UPDATE OF status ON shipping_jobs WHEN NEW.status='dispatched' AND EXISTS(SELECT 1 FROM shipping_jobs WHERE status='dispatched') BEGIN SELECT RAISE(ABORT,'guard failed on second dispatch'); END;`,
  );
  await assert.rejects(f.send(input), { status: 409 });
  assert.equal((await f.read()).current.length, 2);
  assert.ok(
    (await listParcels(f.db, f.orderId)).every(
      (p) => p.method === null && p.trackingCode === null && p.version === 0,
    ),
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) n FROM parcel_operation_events WHERE action IN ('combined_book','assign','dispatch')",
      )
      .get()?.n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='combined.book'")
      .get()?.n,
    0,
  );
  await f.enable(false);
  await assert.rejects(f.send(input), /paused/);
  await f.act('cancel');
  await f.store(await f.transfer('release'));
  assert.equal((await f.read()).current.length, 1);
});
void test('scheduled shutdown at commit stops a stale pickup while both parcels remain sealed', async (t) => {
  const f = await combinedFixture();
  t.after(async () => f.dispose());
  await f.enable(true);
  await f.act('propose');
  await f.act('approve', 'reviewer');
  const until = Date.now() + 650;
  await f.enable(false, 'combinedShipping', until);
  const input = await f.command('book');
  const delayed = {
    prepare: f.db.prepare.bind(f.db),
    batch: async (batch: D1PreparedStatement[]) => {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(0, until - Date.now() + 50)),
      );
      return f.db.batch(batch);
    },
  } as D1Database;
  await assert.rejects(changeCombinedShipping(delayed, 'owner', input), {
    status: 409,
  });
  assert.equal((await f.desk()).active, false);
  assert.equal((await f.read()).current.length, 2);
  await f.act('cancel');
});
void test('failed combined delivery and return update both jobs once even when a courier is retired', async (t) => {
  const f = await combinedFixture();
  t.after(async () => f.dispose());
  await f.enable(true);
  await f.act('propose');
  await f.act('approve', 'reviewer');
  await f.act('book');
  await saveDeliveryPartner(f.db, 'owner', {
    ...f.partner,
    status: 'not_in_use',
    expectedRevision: 1,
    requestId: 'retired-hand',
  });
  await f.act('fail');
  await f.act('return_to_origin');
  await assert.rejects(f.act('retry'), { status: 409 });
  const back = await f.command('receive_return');
  const beforeReturn = await listParcels(f.db, f.orderId);
  const staleReturn = {
    prepare: f.db.prepare.bind(f.db),
    batch: async (batch: D1PreparedStatement[]) => {
      f.sqlite
        .prepare(
          'UPDATE shipping_parcels SET version=version+1 WHERE shipping_job_id=?',
        )
        .run(back.jobIds[1]);
      return f.db.batch(batch);
    },
  } as D1Database;
  await assert.rejects(changeCombinedShipping(staleReturn, 'owner', back), {
    status: 409,
  });
  assert.ok(
    (await listParcels(f.db, f.orderId)).every((p) => p.status === 'returning'),
  );
  assert.equal(
    (await listParcels(f.db, f.orderId)).find((p) => p.id === back.jobIds[0])!
      .version,
    beforeReturn.find((p) => p.id === back.jobIds[0])!.version,
  );
  const refreshed = await f.command('receive_return');
  const saved = await f.send(refreshed);
  assert.deepEqual(await f.send(refreshed), saved);
  assert.equal((await f.desk()).rows.length, 0);
  const tracking = await findOrderTracking(
    f.db,
    f.placed.orderNumber,
    'buyer@example.test',
  );
  assert.equal(tracking?.parcels?.length, 2);
  assert.ok(
    tracking?.parcels?.every(
      (p) =>
        p.status === 'returned' &&
        p.combinedShipping &&
        p.trackingReference === 'ONE-1234',
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(tracking),
    /quote|SEAL-20|warehouse|owner|reviewer|sellerId|sellerName|buyer@example.test|not_reached/i,
  );
  assert.equal(
    await findOrderTracking(f.db, f.placed.orderNumber, 'other@example.test'),
    null,
  );
  assert.ok(
    (await listParcels(f.db, f.orderId)).every((p) => p.status === 'returned'),
  );
});

void test('a cancellation request stops pickup and staff must clear the approval before cancelling a parcel', async (t) => {
  const f = await combinedFixture();
  t.after(async () => f.dispose());
  await f.enable(true);
  await f.act('propose');
  await f.act('approve', 'reviewer');
  const pickup = await f.command('book');
  const sellerIds = ['seller-a'];
  const facts = await cancellationPreview(f.db, f.access, sellerIds);
  await cancelSelectedParcels(f.db, f.access, {
    sellerIds,
    fingerprint: facts.fingerprint,
    requestId: 'review-request',
    note: 'Please cancel the first shop parcel.',
    now: Date.now(),
  });
  await assert.rejects(f.send(pickup), /Check the order/);
  const staff = { orderNumber: f.placed.orderNumber, actorId: 'owner' };
  const review = await cancellationPreview(f.db, staff, sellerIds);
  await assert.rejects(
    cancelSelectedParcels(f.db, staff, {
      sellerIds,
      fingerprint: review.fingerprint,
      requestId: 'review-accept',
      reviewId: 'review-request',
      note: 'Accept the first shop cancellation.',
      now: Date.now(),
    }),
    /Combined shipping/,
  );
  await f.act('cancel');
  assert.equal((await f.read()).current.length, 2);
});

void test('a pause after reading the switch cannot be mistaken for permission to hand over the parcels', async (t) => {
  const f = await combinedFixture();
  t.after(async () => f.dispose());
  await f.enable(true);
  await f.act('propose');
  await f.act('approve', 'reviewer');
  const input = await f.command('book');
  let paused = false;
  const race = {
    batch: f.db.batch.bind(f.db),
    prepare(sql: string) {
      const statement = f.db.prepare(sql);
      if (!sql.includes('SELECT value FROM marketplace_settings'))
        return statement;
      return {
        bind(...values: string[]) {
          const bound = statement.bind(...values);
          if (paused || values[0] !== 'control:combinedShipping') return bound;
          return {
            async first() {
              const prior = await bound.first();
              paused = true;
              await f.enable(false);
              return prior;
            },
          };
        },
      };
    },
  } as D1Database;
  await assert.rejects(changeCombinedShipping(race, 'owner', input), {
    status: 409,
  });
  assert.equal(paused, true);
  assert.equal((await f.read()).current.length, 2);
  assert.equal((await f.desk()).active, false);
  await f.act('cancel');
  assert.ok(
    (await listAdminOrderParcels(f.db, f.orderId)).every(
      (p) => !p.combinedShipping,
    ),
  );
});

void test('one courier receipt covers the pair, with no expenses before pickup or duplicate across jobs', async (t) => {
  const f = await combinedFixture();
  t.after(async () => f.dispose());
  await f.enable(true);
  await f.act('propose');
  await f.act('approve', 'reviewer');
  const parcels = () => listAdminOrderParcels(f.db, f.orderId);
  assert.deepEqual(
    (await parcels()).map((p) => p.combinedShipping),
    ['approved', 'approved'],
  );
  const expense = { amountPaisa: 12500, reference: 'FICT-AD-001' };
  await assert.rejects(f.operate('record_cost', expense), /after pickup/);
  await f.act('book');
  const jobs = await parcels();
  assert.deepEqual(
    jobs.map((p) => p.combinedShipping),
    ['booked', 'booked'],
  );
  const recorded = await f.operate('record_cost', expense);
  await operateParcel(f.db, recorded);
  await assert.rejects(
    f.operate('record_cost', {
      ...expense,
      jobId: jobs[1].id,
      version: jobs[1].version,
      reference: ' fict-ad-001 ',
    }),
    /once for each courier receipt/,
  );
  assert.equal(
    (await parcels()).reduce((amount, p) => amount + p.courierCostPaisa, 0),
    12500,
  );
  await f.act('deliver');
  assert.ok((await parcels()).every((p) => p.status === 'delivered'));
});
