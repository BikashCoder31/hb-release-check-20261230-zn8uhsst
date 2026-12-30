import assert from 'node:assert/strict';
import test from 'node:test';
import {
  origin,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { transitionSellerFulfillment } from '../lib/db/repositories/fulfillment';
import { getOrderReceipt } from '../lib/db/repositories/orders';
import {
  readDeliveryChange,
  changeDelivery,
  type DeliveryChangeView,
  type DeliveryReview,
} from '../lib/orders/delivery-change';
import { changePacking } from '../lib/orders/packing-change';
import { readCourierBookingDetails } from '../app/admin/orders/dispatch/read-courier-details';
import { readDispatchParcels } from '../app/admin/orders/dispatch/read-dispatch';

const actor = { userId: 'checkout-buyer', authSubject: 'checkout-buyer' };
const sellerId = 'seller-a';
const edit = (view: DeliveryChangeView) => ({
  action: 'review',
  sellerId,
  version: view.version,
  locality: 'Fictional house 8',
  ward: '04',
  landmark: 'Fictional gate',
  postalCode: '44702',
  useVerifiedPhone: false,
});
async function availability(
  db: D1Database,
  mode: 'paused' | 'selected',
  shops: string[],
  starts: number | null = null,
) {
  const { setting } = await readControl(db, 'deliveryChanges');
  return saveControl(db, 'owner', {
    key: 'deliveryChanges',
    revision: setting.revision,
    currentStart: setting.planned?.at ?? null,
    rule: { mode, shops, checks: [] },
    reason: 'Check delivery corrections on a temporary order.',
    starts,
  });
}

void test('the buyer reviews an unchanged price and confirms the exact address. Checkout documents, saved addresses, payment, stock and identity stay intact and dispatch sees the new details', async () => {
  const f = await commerceOrderFixture();
  try {
    const { POST } = await import('../app/orders/[orderNumber]/delivery/route');
    const db = f.database,
      orderNumber = f.placed.orderNumber;
    state.db = db;
    const path = '/orders/' + orderNumber + '/delivery',
      context = { params: Promise.resolve({ orderNumber }) };
    const send = (input: unknown, user = actor.userId, intended = user) => {
      state.actor = user;
      return POST(post(path, input, intended), context);
    };
    f.sqlite
      .prepare(
        "UPDATE orders SET shipping_address_json=json_set(shipping_address_json,'$.phone','9800000000') WHERE id=?",
      )
      .run(f.orderId);
    const snapshot = () => [
      ...[
        'addresses',
        'order_documents',
        'order_items',
        'products',
        'payments',
        'shipping_jobs',
        'shipping_parcels',
        'shipments',
        'users',
      ].map((table) => f.sqlite.prepare('SELECT * FROM ' + table).all()),
      f.sqlite
        .prepare(
          'SELECT source_address_id,customer_phone,delivery_rate_snapshot_json,payment_status,grand_total_paisa FROM orders WHERE id=?',
        )
        .get(f.orderId),
    ];
    const before = snapshot();
    const receipt = async () =>
      (await getOrderReceipt(db, orderNumber, null, actor.userId))!;
    const view = await readDeliveryChange(db, orderNumber, actor);
    assert.ok(view);
    assert.equal(view.verifiedPhone, '+9779811111111');
    const input = { ...edit(view), useVerifiedPhone: true };
    const cross = post(path, input, actor.userId);
    cross.headers.set('origin', origin + '.invalid');
    assert.equal((await POST(cross, context)).status, 403);
    assert.equal((await send(input, actor.userId, 'other')).status, 403);
    assert.equal((await send(input, actor.userId, '')).status, 403);
    assert.notEqual((await send(input, 'user-a')).status, 200);
    for (const extra of [
      { phone: '9811111111' },
      { district: 'Kaski' },
      { locality: 'x' },
      { ward: '100' },
      { landmark: 'unsafe\ntext' },
      { totalPaisa: 0 },
      { quantity: 1 },
    ])
      assert.equal((await send({ ...input, ...extra })).status, 400);
    const response = await send(input);
    assert.equal(
      response.status,
      200,
      response.ok ? '' : await response.text(),
    );
    assert.match(response.headers.get('Cache-Control')!, /no-store/);
    const { review } = (await response.json()) as { review: DeliveryReview };
    assert.equal(review.originalPaisa, f.placed.grandTotalPaisa);
    assert.equal(review.revisedPaisa, review.originalPaisa);
    assert.equal(review.deliveryPaisa, (await receipt()).deliveryChargePaisa);
    assert.equal(review.next.ward, '4');
    assert.equal(review.next.phone, view.verifiedPhone);
    assert.equal((await receipt()).address.locality, view.current.locality);
    const confirm = {
      ...input,
      action: 'confirm',
      confirmation: review.confirmation,
    };
    assert.equal(
      (await send({ ...confirm, locality: 'A different street' })).status,
      409,
    );
    assert.equal(
      (await send({ ...confirm, version: 'a'.repeat(64) })).status,
      409,
    );
    const saved = await send(confirm);
    assert.equal(saved.status, 200, await saved.text());
    assert.equal((await send(confirm)).status, 200);
    const after = await receipt();
    assert.equal(after.address.locality, input.locality);
    assert.equal(after.address.phone, view.verifiedPhone);
    assert.equal(after.address.ward, '4');
    assert.equal(after.grandTotalPaisa, review.originalPaisa);
    assert.deepEqual(snapshot(), before);
    const history = f.sqlite
      .prepare(
        "SELECT actor_id,note FROM order_response_events WHERE case_state='delivery_corrected'",
      )
      .all();
    assert.equal(history.length, 1);
    assert.equal(history[0].actor_id, actor.userId);
    assert.doesNotMatch(
      String(history[0].note),
      /Fictional|9811111111|9800000000|44702/,
    );
    assert.equal((await send(input)).status, 409);
    for (const action of ['start_packing', 'ready_for_pickup'] as const) {
      await transitionSellerFulfillment(db, {
        orderId: f.orderId,
        sellerId,
        actorId: 'user-a',
        action,
        requestId: 'delivery-' + action,
        note: 'Check the parcel in the isolated test.',
        now: Date.now(),
      });
      assert.equal(await readDeliveryChange(db, orderNumber, actor), null);
    }
    const parcels = await readDispatchParcels(db, {
      orderId: f.orderId,
      sellerId,
    });
    const [details] = await readCourierBookingDetails(db, parcels);
    assert.equal(details.phone, view.verifiedPhone);
    assert.match(details.address, /Ward 4, Fictional house 8, Fictional gate/);
    assert.equal(details.codDuePaisa, review.originalPaisa);
    assert.equal((await send(confirm)).status, 200);
    assert.equal((await send({ ...confirm, ward: '2' })).status, 409);
  } finally {
    state.db = null;
    await f.dispose();
  }
});

void test('a checkout with multiple parcels or a wallet payment cannot share a delivery correction', async () => {
  for (const [multi, credit] of [
    [true, 0],
    [false, 5000],
  ] as const) {
    const f = await commerceOrderFixture(multi, credit);
    try {
      assert.equal(
        await readDeliveryChange(f.database, f.placed.orderNumber, actor),
        null,
      );
      await assert.rejects(
        changeDelivery(f.database, f.placed.orderNumber, actor, {
          action: 'review',
          sellerId,
          version: '1'.repeat(64),
          locality: 'New street',
          ward: '',
          landmark: '',
          postalCode: '',
          useVerifiedPhone: false,
        }),
        /cannot be changed/,
      );
    } finally {
      await f.dispose();
    }
  }
});

void test('settings and the database clock gate confirmation and retries, including a pause at commit', async () => {
  const f = await commerceOrderFixture();
  try {
    const db = f.database,
      order = f.placed.orderNumber;
    const read = () => readDeliveryChange(db, order, actor);
    const submit = (body: Record<string, unknown>) =>
      changeDelivery(db, order, actor, body);
    const original = await read();
    assert.ok(original);
    await availability(db, 'selected', ['seller-b']);
    assert.equal(await read(), null);
    await assert.rejects(submit(edit(original)), /paused/);
    await availability(db, 'selected', [sellerId]);
    await assert.rejects(submit(edit(original)), /changed/);
    const at = Date.now() + 600000;
    await availability(db, 'paused', [], at);
    const active = await read();
    assert.ok(active);
    const review = await submit(edit(active));
    assert.ok('review' in review);
    const confirm = {
      ...edit(active),
      action: 'confirm',
      confirmation: review.review.confirmation,
    };
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      db.batch = batch;
      f.sqlite.function('strftime', { varargs: true }, (...args) =>
        String(args[0]) === '%s'
          ? String(Math.floor(at / 1000))
          : ((at % 60000) / 1000).toFixed(3).padStart(6, '0'),
      );
      return batch(statements);
    };
    await assert.rejects(submit(confirm), /changed/);
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT COUNT(*) AS n FROM order_response_events WHERE case_state='delivery_corrected'",
        )
        .get()?.n,
      0,
    );
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT json_extract(shipping_address_json,'$.locality') AS street FROM orders WHERE id=?",
        )
        .get(f.orderId)?.street,
      original.current.locality,
    );
  } finally {
    await f.dispose();
  }
});

void test('a hold, verification loss or a new courier blocks a reviewed address before the write', async () => {
  const f = await commerceOrderFixture();
  try {
    const db = f.database,
      order = f.placed.orderNumber;
    const read = () => readDeliveryChange(db, order, actor);
    const initial = await read();
    assert.ok(initial);
    const buyer = {
      role: 'customer' as const,
      customer: { id: actor.userId, authSubject: actor.authSubject },
      receiptTokenHash: null,
    };
    await changePacking(db, order, buyer, {
      action: 'ask',
      choice: 'paper',
      totalPaisa: f.placed.grandTotalPaisa,
      sellerId,
      previousId: null,
    });
    assert.equal(await read(), null);
    const previousId = f.sqlite
      .prepare("SELECT id FROM order_response_events WHERE case_state='ask'")
      .get()!.id;
    await changePacking(db, order, buyer, {
      action: 'withdraw',
      sellerId,
      previousId,
    });
    const active = await read();
    assert.ok(active);
    const reviewed = await changeDelivery(db, order, actor, edit(active));
    assert.ok('review' in reviewed);
    const confirm = {
      ...edit(active),
      action: 'confirm',
      confirmation: reviewed.review.confirmation,
    };
    const batch = db.batch.bind(db);
    const run = async (interrupt: () => Promise<void>) => {
      db.batch = async (statements) => {
        db.batch = batch;
        await interrupt();
        return batch(statements);
      };
      await assert.rejects(
        changeDelivery(db, order, actor, confirm),
        /changed/,
      );
      assert.equal(
        f.sqlite
          .prepare(
            "SELECT COUNT(*) AS n FROM order_response_events WHERE case_state='delivery_corrected'",
          )
          .get()?.n,
        0,
      );
    };
    await run(async () => {
      f.sqlite
        .prepare(
          "UPDATE account_phone_verifications SET phone='+9779800000000' WHERE user_id=?",
        )
        .run(actor.userId);
    });
    assert.equal(await read(), null);
    f.sqlite
      .prepare(
        "UPDATE account_phone_verifications SET phone='+9779811111111' WHERE user_id=?",
      )
      .run(actor.userId);
    await run(async () => {
      await f.operate('assign', {
        method: 'courier',
        courierName: 'Fictional Courier',
        trackingCode: 'LOCAL-ONLY',
      });
    });
    assert.equal(await read(), null);
  } finally {
    await f.dispose();
  }
});
