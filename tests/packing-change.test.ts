import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fixture,
  origin,
  post,
  state,
  target,
} from './helpers/cancellation-fulfillment-fixture';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import {
  cancellationPreview,
  cancelSelectedParcels,
} from '../lib/cancellation/repository';
import {
  changePacking,
  packingInbox,
  packingListForParcel,
  readPackingChanges,
  type PackingActor,
} from '../lib/orders/packing-change';
import { transitionSellerFulfillment } from '../lib/db/repositories/fulfillment';

const buyer = (id: string): PackingActor => ({
  role: 'customer',
  customer: { id, authSubject: id },
  receiptTokenHash: null,
});
const shop = (id: string): PackingActor => ({
  role: 'seller',
  id,
  authSubject: id,
});
const admin: PackingActor = {
  role: 'staff',
  id: 'owner',
  authSubject: 'owner',
};
async function control(
  db: D1Database,
  actor: string,
  shops: string[],
  starts: number | null = null,
  responseHours = 24,
) {
  const { setting } = await readControl(db, 'orderChanges');
  await saveControl(db, actor, {
    key: 'orderChanges',
    revision: setting.revision,
    currentStart: setting.planned?.at ?? null,
    rule: {
      mode: shops.length ? 'selected' : 'paused',
      shops,
      checks: [],
      responseHours,
    },
    reason: 'Test the shops that can take new requests.',
    starts,
  });
}

void test('packing checks the displayed time and keeps an open deadline after a change or pause', async (t) => {
  const f = await commerceOrderFixture(true);
  t.after(() => f.dispose());
  const db = f.database;
  const order = f.placed.orderNumber;
  const customer = buyer('checkout-buyer');
  const sellerId = 'seller-a';
  const read = async () =>
    (await readPackingChanges(db, order, customer)).get(sellerId)!;
  const ask = {
    sellerId,
    action: 'ask',
    choice: 'paper',
    previousId: null,
    totalPaisa: f.placed.grandTotalPaisa,
  };
  assert.equal((await read()).responseHours, 24);
  await control(db, 'owner', [sellerId], null, 3);
  assert.equal((await read()).responseHours, 3);
  await assert.rejects(
    changePacking(db, order, customer, ask),
    /time to agree changed/,
  );
  await assert.rejects(
    changePacking(db, order, customer, { ...ask, responseHours: 24 }),
    /time to agree changed/,
  );
  const fresh = { ...ask, responseHours: 3 };
  await changePacking(db, order, customer, fresh);
  const first = (await read()).previous!;
  assert.equal(first.expiresAt! - first.at, 3 * 3600000);
  await control(db, 'owner', [sellerId], null, 1);
  await changePacking(db, order, customer, fresh);
  assert.equal((await read()).previous?.expiresAt, first.expiresAt);
  await control(db, 'owner', []);
  await changePacking(db, order, shop('user-a'), {
    sellerId,
    action: 'offer',
    previousId: first.id,
  });
  assert.equal((await read()).previous?.expiresAt, first.expiresAt);
});

void test('a scoped packing request holds just that parcel. The exact review and buyer answer survive a pause without changing totals, stock or payment', async () => {
  const f = await commerceOrderFixture(true);
  try {
    const db = f.database,
      order = f.placed.orderNumber,
      customer = buyer('checkout-buyer'),
      seller = shop('user-a'),
      sellerId = 'seller-a';
    const snapshot = () => [
      f.sqlite
        .prepare(
          'SELECT grand_total_paisa,payment_status,shipping_address_json FROM orders WHERE id=?',
        )
        .get(f.orderId),
      f.sqlite
        .prepare('SELECT id,inventory_quantity FROM products ORDER BY id')
        .all(),
      f.sqlite
        .prepare('SELECT * FROM payments WHERE order_id=?')
        .all(f.orderId),
    ];
    const original = snapshot();
    const read = (actor: PackingActor) => readPackingChanges(db, order, actor);
    const submit = (actor: PackingActor, input: Record<string, unknown>) =>
      changePacking(db, order, actor, { sellerId, ...input });
    const ask = {
      action: 'ask',
      choice: 'paper',
      previousId: null,
      totalPaisa: f.placed.grandTotalPaisa,
    };
    assert.equal((await read(customer)).size, 2);
    await control(db, 'owner', [sellerId]);
    assert.deepEqual([...(await read(customer)).keys()], [sellerId]);
    await assert.rejects(
      submit(customer, { ...ask, sellerId: 'seller-b' }),
      /paused/,
    );
    await assert.rejects(
      submit(customer, { ...ask, totalPaisa: 0 }),
      /total changed/,
    );
    await assert.rejects(
      submit(customer, { ...ask, address: 'Anywhere' }),
      /choice/,
    );
    await assert.rejects(submit(buyer('user-a'), ask), /Open this order/);
    await assert.rejects(
      submit(
        { role: 'customer', customer: null, receiptTokenHash: 'receipt' },
        ask,
      ),
      /Open this order/,
    );
    await submit(customer, ask);
    const record = (await read(seller)).get(sellerId)!;
    assert.equal(record.totalPaisa, undefined);
    assert.equal(record.previous?.choice, 'paper');
    assert.equal((await packingInbox(db, seller)).length, 1);
    assert.equal((await packingInbox(db, shop('user-b'))).length, 0);
    assert.equal((await packingInbox(db, admin)).length, 1);
    assert.equal((await read(shop('user-b'))).size, 0);
    await control(db, 'owner', []);
    await submit(customer, ask);
    await assert.rejects(
      submit(customer, { ...ask, choice: 'plain' }),
      /request changed/,
    );
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT count(*) AS n FROM order_fulfillment_holds WHERE source_type='packing_change'",
        )
        .get()?.n,
      1,
    );
    const start = (suffix: string) =>
      transitionSellerFulfillment(db, {
        orderId: f.orderId,
        sellerId: 'seller-' + suffix,
        actorId: 'user-' + suffix,
        requestId: 'packing-' + suffix,
        action: 'start_packing',
        note: 'Start this parcel now.',
        now: Date.now(),
      });
    await assert.rejects(start('a'), /holds/);
    await start('b');
    await assert.rejects(
      f.operate('assign', {
        method: 'courier',
        courierName: 'Fictional Courier',
        trackingCode: 'LOCAL-FIXTURE',
      }),
      /packing request/,
    );
    assert.throws(
      () =>
        f.sqlite
          .prepare(
            "UPDATE order_items SET fulfillment_status='dispatched' WHERE order_id=? AND seller_id=?",
          )
          .run(f.orderId, sellerId),
      /held/,
    );
    const offer = { previousId: record.previous!.id, action: 'offer' };
    await assert.rejects(submit(shop('user-b'), offer), /Open this order/);
    await assert.rejects(submit(customer, offer), /choice/);
    await assert.rejects(submit(admin, offer), /choice/);
    await submit(seller, offer);
    await submit(seller, offer);
    await assert.rejects(
      submit(seller, { ...offer, action: 'decline', reason: 'cost' }),
      /request changed/,
    );
    const confirm = {
      action: 'confirm',
      previousId: (await read(customer)).get(sellerId)!.previous!.id,
      totalPaisa: ask.totalPaisa,
    };
    await assert.rejects(
      submit(customer, { ...confirm, previousId: offer.previousId }),
      /request changed/,
    );
    await assert.rejects(
      submit(customer, { ...confirm, totalPaisa: ask.totalPaisa - 1 }),
      /total changed/,
    );
    await submit(customer, confirm);
    await submit(customer, confirm);
    assert.equal((await packingInbox(db, seller)).length, 0);
    await start('a');
    const ready = {
      orderId: f.orderId,
      sellerId,
      actorId: 'user-a',
      requestId: 'confirm-packed',
      action: 'ready_for_pickup' as const,
      note: 'Checked the parcel.',
      now: Date.now(),
    };
    await assert.rejects(
      transitionSellerFulfillment(db, ready),
      /steps changed/,
    );
    const checklist = packingListForParcel(
      undefined,
      (await read(seller)).get(sellerId)?.previous,
    );
    assert.match(checklist!.checks[0], /paper/);
    await transitionSellerFulfillment(db, { ...ready, checklist });
    assert.deepEqual(snapshot(), original);
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT count(*) AS n FROM order_response_events WHERE source_key LIKE 'packing-change:%'",
        )
        .get()?.n,
      3,
    );
  } finally {
    await f.dispose();
  }
});

void test('native requests reject other identities, keep other holds and recover a stalled review through Super Admin', async () => {
  const f = await fixture();
  try {
    const { POST } = await import('../app/orders/[orderNumber]/packing/route');
    const x = await target(f, 'fulfillment');
    const orderNumber = f.order.orderNumber,
      sellerId = String(f.rows[0].sellerId);
    const path = '/orders/' + orderNumber + '/packing',
      context = { params: Promise.resolve({ orderNumber }) };
    const send = (
      actor: string,
      body: Record<string, unknown>,
      intended = actor,
    ) => {
      state.actor = actor;
      return POST(post(path, { sellerId, ...body }, intended), context);
    };
    const ask = {
      role: 'customer',
      action: 'ask',
      choice: 'plain',
      previousId: null,
      totalPaisa: f.order.grandTotalPaisa,
    };
    const cross = post(path, { sellerId, ...ask }, 'customer');
    cross.headers.set('origin', origin + '.invalid');
    assert.equal((await POST(cross, context)).status, 403);
    assert.equal((await send('customer', ask, 'someone-else')).status, 403);
    assert.equal(
      (await send('customer', { ...ask, choice: 'toString' })).status,
      400,
    );
    const result = await send('customer', ask);
    assert.equal(result.status, 200, await result.text());
    state.actor = x.actorId;
    const blocked = await x.api.POST(
      post(x.path, x.body, x.actorId),
      x.context,
    );
    assert.equal(blocked.status, 409, await blocked.text());
    const previousId = (
      await readPackingChanges(f.db, orderNumber, buyer('customer'))
    ).get(sellerId)!.previous!.id;
    const decline = {
      role: 'staff',
      action: 'decline',
      reason: 'safety',
      previousId,
    };
    assert.equal((await send('customer', decline)).status, 403);
    assert.equal(
      (
        await send(
          'customer',
          { role: 'seller', previousId, action: 'offer' },
          x.actorId,
        )
      ).status,
      403,
    );
    const preview = await cancellationPreview(
      f.db,
      { orderNumber, customerId: 'customer' },
      [sellerId],
    );
    await cancelSelectedParcels(
      f.db,
      { orderNumber, customerId: 'customer' },
      {
        sellerIds: [sellerId],
        fingerprint: preview.fingerprint,
        requestId: 'separate-review',
        note: 'Review cancelling this paid parcel.',
        now: Date.now(),
      },
    );
    assert.equal(
      (await send(x.actorId, { role: 'seller', previousId, action: 'offer' }))
        .status,
      409,
    );
    const staff = String(
      f.sqlite
        .prepare(
          "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
        )
        .get()!.user_id,
    );
    const rejected = await send(staff, decline);
    assert.equal(rejected.status, 200, await rejected.text());
    assert.deepEqual(
      f.sqlite
        .prepare(
          'SELECT source_type FROM order_fulfillment_holds WHERE order_item_id=? AND ended_at IS NULL',
        )
        .all(f.rows[0].id)
        .map((r) => r.source_type),
      ['cancellation_review'],
    );
    assert.equal(
      (await readPackingChanges(f.db, orderNumber, buyer('customer'))).get(
        sellerId,
      )?.previous?.reason,
      'safety',
    );
  } finally {
    state.db = null;
    f.dispose();
  }
});

void test('a scheduled pause crossing the commit boundary rolls back the request and all its holds', async () => {
  const f = await fixture();
  try {
    const staff = String(
      f.sqlite
        .prepare(
          "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
        )
        .get()!.user_id,
    );
    const at = Date.now() + 600000;
    await control(f.db, staff, [], at);
    const user = buyer('customer'),
      order = f.order.orderNumber,
      sellerId = String(f.rows[0].sellerId);
    const cmd = {
      action: 'ask',
      choice: 'plain',
      previousId: null,
      totalPaisa: f.order.grandTotalPaisa,
      sellerId,
    };
    assert.equal((await readPackingChanges(f.db, order, user)).size, 1);
    f.setClock(at);
    await assert.rejects(
      changePacking(f.db, order, user, cmd),
      /access changed/,
    );
    assert.equal((await packingInbox(f.db, user)).length, 0);
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT count(*) AS n FROM order_response_events WHERE source_key LIKE 'packing-change:%'",
        )
        .get()?.n,
      0,
    );
  } finally {
    state.db = null;
    f.dispose();
  }
});

void test('withdrawal frees only the chosen parcel and an actual cancellation ends the remaining request', async () => {
  const f = await commerceOrderFixture(true);
  try {
    const db = f.database,
      order = f.placed.orderNumber,
      customer = buyer('checkout-buyer');
    for (const sellerId of ['seller-a', 'seller-b'])
      await changePacking(db, order, customer, {
        sellerId,
        action: 'ask',
        choice: 'separate',
        previousId: null,
        totalPaisa: f.placed.grandTotalPaisa,
      });
    const previousId = (await readPackingChanges(db, order, customer)).get(
      'seller-b',
    )!.previous!.id;
    await changePacking(db, order, customer, {
      sellerId: 'seller-b',
      action: 'withdraw',
      previousId,
    });
    assert.equal((await packingInbox(db, customer)).length, 1);
    const preview = await cancellationPreview(db, f.access, ['seller-a']);
    await cancelSelectedParcels(db, f.access, {
      sellerIds: ['seller-a'],
      fingerprint: preview.fingerprint,
      requestId: 'cancel-a',
      note: 'Cancel only the first parcel.',
      now: Date.now(),
    });
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT count(*) AS n FROM order_fulfillment_holds WHERE source_type='packing_change' AND ended_at IS NULL",
        )
        .get()?.n,
      0,
    );
    assert.equal(
      (await readPackingChanges(db, order, customer)).get('seller-a')
        ?.cancelled,
      true,
    );
  } finally {
    await f.dispose();
  }
});

void test('a courier assignment that wins the race blocks a stale packing form at commit and keeps the other shop available', async () => {
  const f = await commerceOrderFixture(true);
  try {
    const db = f.database,
      order = f.placed.orderNumber;
    const customer = buyer('checkout-buyer');
    const original = db.batch.bind(db);
    let assigned = false;
    db.batch = async (statements) => {
      db.batch = original;
      await f.operate('assign', {
        method: 'courier',
        courierName: 'Fictional Courier',
        trackingCode: 'LOCAL-RACE',
      });
      assigned = true;
      return original(statements);
    };
    await assert.rejects(
      changePacking(db, order, customer, {
        sellerId: 'seller-a',
        action: 'ask',
        choice: 'plain',
        previousId: null,
        totalPaisa: f.placed.grandTotalPaisa,
      }),
      /access changed/,
    );
    assert.ok(assigned);
    assert.equal((await packingInbox(db, customer)).length, 0);
    assert.deepEqual(
      [...(await readPackingChanges(db, order, customer)).keys()],
      ['seller-b'],
    );
    const cmd = {
      sellerId: 'seller-b',
      action: 'ask',
      choice: 'plain',
      previousId: null,
      totalPaisa: f.placed.grandTotalPaisa,
    };
    await changePacking(db, order, customer, cmd);
    const previousId = (await readPackingChanges(db, order, customer)).get(
      'seller-b',
    )!.previous!.id;
    await changePacking(db, order, customer, {
      sellerId: 'seller-b',
      action: 'withdraw',
      previousId,
    });
    const last = (await readPackingChanges(db, order, customer)).get(
      'seller-b',
    )!;
    assert.equal(last.canAsk, true);
    await changePacking(db, order, customer, {
      ...cmd,
      choice: 'paper',
      previousId: last.previous!.id,
    });
    await changePacking(db, order, customer, cmd);
    assert.equal(
      (await readPackingChanges(db, order, customer)).get('seller-b')!.previous!
        .choice,
      'paper',
    );
    assert.equal((await packingInbox(db, customer)).length, 1);
  } finally {
    await f.dispose();
  }
});

void test('a guest receipt loses access as soon as an account owns the order, including a change during the write', async () => {
  const f = await commerceOrderFixture();
  try {
    const db = f.database,
      order = f.placed.orderNumber;
    const guest: PackingActor = {
      role: 'customer',
      customer: null,
      receiptTokenHash: 'receipt',
    };
    f.sqlite
      .prepare('UPDATE orders SET customer_id=NULL WHERE id=?')
      .run(f.orderId);
    const request = {
      sellerId: 'seller-a',
      action: 'ask',
      choice: 'plain',
      previousId: null,
      totalPaisa: f.placed.grandTotalPaisa,
    };
    await assert.rejects(
      changePacking(
        db,
        order,
        { ...guest, receiptTokenHash: 'unrelated' },
        request,
      ),
      /Open this order/,
    );
    await changePacking(db, order, guest, request);
    const previousId = (await readPackingChanges(db, order, guest)).get(
      'seller-a',
    )!.previous!.id;
    const withdraw = { sellerId: 'seller-a', action: 'withdraw', previousId };
    const original = db.batch.bind(db);
    db.batch = async (statements) => {
      db.batch = original;
      f.sqlite
        .prepare("UPDATE orders SET customer_id='checkout-buyer' WHERE id=?")
        .run(f.orderId);
      return original(statements);
    };
    await assert.rejects(
      changePacking(db, order, guest, withdraw),
      /access changed/,
    );
    assert.equal((await readPackingChanges(db, order, guest)).size, 0);
    await assert.rejects(
      changePacking(db, order, guest, request),
      /Open this order/,
    );
    const customer = buyer('checkout-buyer');
    assert.equal((await packingInbox(db, customer)).length, 1);
    await changePacking(db, order, customer, withdraw);
    assert.equal((await packingInbox(db, customer)).length, 0);
  } finally {
    await f.dispose();
  }
});

void test('packing offers expire at the database deadline and the scheduled worker releases only their holds once', async () => {
  const f = await fixture();
  try {
    const { processOrderResponseFollowup } =
      await import('../lib/orders/response-followup');
    const user = buyer('customer'),
      seller = shop('registered-owner'),
      order = f.order.orderNumber,
      sellerId = String(f.rows[0].sellerId);
    const read = async () =>
      (await readPackingChanges(f.db, order, user)).get(sellerId)!;
    const totalPaisa = f.order.grandTotalPaisa;
    await changePacking(f.db, order, user, {
      action: 'ask',
      choice: 'paper',
      sellerId,
      previousId: null,
      totalPaisa,
    });
    const ask = (await read()).previous!;
    const due = ask.expiresAt!;
    assert.equal(due - ask.at, 86400000);
    const scope = {
      portionId: String(f.rows[0].portionId),
      orderId: f.orderId,
    };
    f.setClock(due - 1);
    await changePacking(f.db, order, seller, {
      action: 'offer',
      sellerId,
      previousId: ask.id,
    });
    const offer = (await read()).previous!;
    assert.equal(offer.expiresAt, due);
    await processOrderResponseFollowup(f.db, 1, scope);
    assert.equal((await read()).previous?.action, 'offer');
    f.setClock(due);
    await assert.rejects(
      changePacking(f.db, order, user, {
        action: 'confirm',
        sellerId,
        previousId: offer.id,
        totalPaisa,
      }),
      /Time is up/,
    );
    await assert.rejects(
      changePacking(f.db, order, user, {
        action: 'expire',
        sellerId,
        previousId: offer.id,
        totalPaisa,
      }),
      /Review the packing/,
    );
    f.sqlite
      .prepare(`INSERT INTO order_fulfillment_holds
      (id,order_item_id,reason,source_type,source_id,prevents_preparation,prevents_handoff,started_at,review_due_at)
      VALUES('other-hold',?,'safety','safety_review','another',1,1,?,?)`)
      .run(f.rows[0].id, due, due + 1);
    await processOrderResponseFollowup(f.db, 1, {
      ...scope,
      portionId: 'other',
    });
    assert.equal((await read()).previous?.action, 'offer');
    await processOrderResponseFollowup(f.db, 1, scope);
    await processOrderResponseFollowup(f.db, 1, scope);
    const expired = await read();
    assert.equal(expired.previous?.action, 'expire');
    assert.equal(expired.canAsk, false);
    assert.equal((await packingInbox(f.db, user)).length, 0);
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT count(*) AS n FROM order_response_events WHERE case_state='expire'",
        )
        .get()?.n,
      1,
    );
    assert.deepEqual(
      f.sqlite
        .prepare(
          'SELECT id FROM order_fulfillment_holds WHERE ended_at IS NULL',
        )
        .all()
        .map((r) => r.id),
      ['other-hold'],
    );
  } finally {
    state.db = null;
    f.dispose();
  }
});
