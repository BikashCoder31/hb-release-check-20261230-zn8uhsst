import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fixture,
  target,
  state,
  post,
} from './helpers/cancellation-fulfillment-fixture';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';

void test('seller must check the current steps, and can still recover a completed pickup after the switch changes', async () => {
  const f = await fixture();
  try {
    const x = await target(f, 'fulfillment');
    const actor = String(
      f.sqlite
        .prepare(
          "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
        )
        .get()!.user_id,
    );
    const seller = String(f.rows[0].sellerId);
    const start = await x.api.POST(post(x.path, x.body, x.actorId), x.context);
    assert.equal(start.status, 200, await start.text());
    const config = {
      key: 'packing',
      revision: null,
      currentStart: null,
      reason: 'Check fragile items',
      starts: null,
      rule: {
        mode: 'selected',
        shops: [seller],
        checks: ['Check the colour', 'Wrap the vase'],
      },
    };
    await saveControl(f.db, actor, config);
    const { checklist } = await readControl(f.db, 'packing', seller);
    assert.ok(checklist);
    const ready = {
      ...x.body,
      action: 'ready_for_pickup',
      requestId: crypto.randomUUID(),
    };
    const send = (v: unknown) =>
      x.api.POST(post(x.path, v, x.actorId), x.context);
    for (const invalid of [
      undefined,
      { ...checklist, checks: ['Wrap the vase'] },
      { ...checklist, revision: 'old' },
    ]) {
      const reply = await send({ ...ready, checklist: invalid });
      assert.equal(reply.status, 409, await reply.clone().text());
      assert.match(await reply.text(), /packing steps/);
    }
    assert.equal(
      f.sqlite
        .prepare(
          'SELECT fulfillment_status AS stage FROM order_items WHERE order_id=?',
        )
        .get(f.orderId)!.stage,
      'packing',
    );
    const confirmed = { ...ready, checklist };
    const result = await send(confirmed);
    assert.equal(result.status, 200, await result.clone().text());
    await saveControl(f.db, actor, {
      ...config,
      revision: checklist.revision,
      rule: { ...config.rule, mode: 'off', shops: [] },
    });
    assert.deepEqual(await (await send(confirmed)).json(), await result.json());
    const audit = f.sqlite
      .prepare(
        "SELECT next_json AS data FROM audit_logs WHERE action='order.seller.ready_for_pickup' AND request_id=?",
      )
      .get(ready.requestId)!;
    assert.deepEqual(JSON.parse(String(audit.data)).checklist, checklist);
  } finally {
    state.db = null;
    f.dispose();
  }
});

void test('pausing new orders protects the saved order and its exact checkout retry', async () => {
  const f = await fixture();
  try {
    const { createManualBankOrder } =
      await import('../lib/db/repositories/orders');
    const actor = String(
      f.sqlite
        .prepare(
          "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
        )
        .get()!.user_id,
    );
    await saveControl(f.db, actor, {
      key: 'orders',
      revision: null,
      currentStart: null,
      reason: 'Pause during maintenance',
      starts: null,
      rule: { mode: 'paused', shops: [], checks: [] },
    });
    const place = (input: typeof f.input) =>
      createManualBankOrder(
        f.db,
        'manual-bank-cart',
        'manual-bank-receipt',
        input,
        f.now,
        'customer',
      );
    await assert.rejects(
      place({ ...f.input, idempotencyKey: crypto.randomUUID() }),
      /New orders are paused/,
    );
    assert.equal((await place(f.input)).orderNumber, f.order.orderNumber);
    assert.equal(
      f.sqlite
        .prepare('SELECT count(*) AS total FROM orders WHERE id=?')
        .get(f.orderId)?.total,
      1,
    );
  } finally {
    state.db = null;
    f.dispose();
  }
});

void test('the optional header shortcut is restricted to active staff and respects the control', async () => {
  const f = await fixture();
  try {
    const { readStaffShortcut, readStaffNavigation } =
      await import('../lib/auth/staff-workspace-link');
    const actor = f.sqlite
      .prepare(
        "SELECT u.id,u.auth_subject AS subject FROM user_roles r JOIN users u ON u.id=r.user_id WHERE role='super_admin' LIMIT 1",
      )
      .get()!;
    assert.equal(await readStaffShortcut(f.db, 'customer'), null);
    const subject = String(actor.subject);
    const isCustomer = Boolean(f.sqlite.prepare(
      "SELECT 1 FROM user_roles WHERE user_id=? AND role='customer'",
    ).get(actor.id));
    assert.deepEqual(await readStaffNavigation(f.db, subject), {
      staffLabel: 'Back to Super Admin', staffOnly: !isCustomer,
    });
    assert.equal(
      await readStaffShortcut(f.db, String(actor.subject)),
      'Back to Super Admin',
    );
    await saveControl(f.db, String(actor.id), {
      key: 'staffShortcuts',
      revision: null,
      currentStart: null,
      reason: 'Check staff menu',
      starts: null,
      rule: { mode: 'off', shops: [], checks: [] },
    });
    assert.equal(await readStaffShortcut(f.db, String(actor.subject)), null);
    assert.deepEqual(await readStaffNavigation(f.db, subject), {staffLabel: null, staffOnly: !isCustomer});
    if (!isCustomer) {
      f.sqlite.prepare("INSERT INTO user_roles(user_id,role,assigned_at) VALUES(?,'customer',1)").run(actor.id);
      assert.deepEqual(await readStaffNavigation(f.db, subject), {staffLabel: null, staffOnly: false});
    }
  } finally {
    state.db = null;
    f.dispose();
  }
});

void test('a delivered item can get a rating while other parcels are on the way. A pause keeps that review', async () => {
  const f = await fixture();
  try {
    const { getReviewableOrderItem, createProductReview } =
      await import('../lib/db/repositories/customers');
    const { readCustomerOrderParcels } =
      await import('../lib/orders/customer-parcels');
    const actor = String(
      f.sqlite
        .prepare(
          "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
        )
        .get()!.user_id,
    );
    const item = f.sqlite
      .prepare('SELECT id,product_id FROM order_items WHERE order_id=?')
      .get(f.orderId)!;
    const options = {
      userId: 'customer',
      productId: String(item.product_id),
      orderItemId: String(item.id),
      rating: 4,
      title: '',
      body: '',
      requestId: crypto.randomUUID(),
      now: Date.now(),
    };
    f.sqlite
      .prepare("UPDATE orders SET status='dispatched' WHERE id=?")
      .run(f.orderId);
    assert.equal(
      await getReviewableOrderItem(f.db, 'customer', options.productId),
      null,
    );
    await assert.rejects(
      createProductReview(f.db, options),
      /delivered verified purchase/,
    );
    f.sqlite
      .prepare(
        "UPDATE order_items SET fulfillment_status='delivered' WHERE id=?",
      )
      .run(options.orderItemId);
    assert.equal(
      (await getReviewableOrderItem(f.db, 'customer', options.productId))
        ?.orderItemId,
      options.orderItemId,
    );
    const parcels = await readCustomerOrderParcels(f.db, [f.orderId], {
      withCash: false,
    });
    assert.equal(
      parcels
        .get(f.orderId)
        ?.flatMap((p) => p.items)
        .find((i) => i.id === item.id)?.reviewable,
      true,
    );
    await assert.rejects(
      createProductReview(f.db, { ...options, rating: 0 }),
      /Choose a rating/,
    );
    const id = await createProductReview(f.db, options);
    await saveControl(f.db, actor, {
      key: 'reviews',
      revision: null,
      currentStart: null,
      reason: 'Review queue maintenance',
      starts: null,
      rule: { mode: 'off', shops: [], checks: [] },
    });
    assert.equal(await createProductReview(f.db, options), id);
    await assert.rejects(
      createProductReview(f.db, { ...options, requestId: crypto.randomUUID() }),
      /New reviews are paused/,
    );
    assert.equal(
      f.sqlite.prepare('SELECT rating FROM product_reviews WHERE id=?').get(id)
        ?.rating,
      4,
    );
  } finally {
    state.db = null;
    f.dispose();
  }
});

void test('category checks follow selected products and only completed optional checks enter the receipt', async () => {
  const { parcelScope } = await import('../lib/control-centre/parcel-scope');
  const { stepsForItems } = await import('../lib/control-centre/packing');
  const f = await fixture();
  try {
    const x = await target(f, 'fulfillment');
    const actor = String(
      f.sqlite
        .prepare(
          "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
        )
        .get()!.user_id,
    );
    const seller = String(f.rows[0].sellerId);
    const row = f.sqlite
      .prepare(
        'SELECT p.category_id AS cat,i.id AS item FROM order_items i JOIN products p ON p.id=i.product_id WHERE i.order_id=? AND i.seller_id=?',
      )
      .get(f.orderId, seller)!;
    const start = await x.api.POST(post(x.path, x.body, x.actorId), x.context);
    assert.equal(start.status, 200);
    const checks = ['Count the pieces'],
      step = {
        text: 'Protect the rim',
        categoryId: String(row.cat),
        optional: false,
      };
    const rule = {
      mode: 'on',
      shops: [],
      checks,
      extraSteps: [
        step,
        { text: 'Use a ribbon', optional: true, categoryId: null },
      ],
    };
    const save = {
      key: 'packing',
      revision: null,
      currentStart: null,
      reason: 'Keep fragile items safe',
      starts: null,
      rule,
    };
    await assert.rejects(
      saveControl(f.db, actor, {
        ...save,
        rule: { ...rule, extraSteps: [{ ...step, categoryId: 'missing' }] },
      }),
      /category/,
    );
    await assert.rejects(
      saveControl(f.db, actor, {
        ...save,
        rule: { ...rule, extraSteps: [step, step] },
      }),
      /repeated/,
    );
    await saveControl(f.db, actor, save);
    const { checklist, setting } = await readControl(f.db, 'packing', seller);
    const scope = await parcelScope(f.db, f.orderId, seller, setting.rule);
    const expected = stepsForItems(checklist, scope.scope, [String(row.item)])!;
    assert.deepEqual(expected.checks, [...checks, step.text]);
    assert.deepEqual(
      stepsForItems(checklist, scope.scope, ['other'])!.checks,
      checks,
    );
    assert.deepEqual(expected.optional, ['Use a ribbon']);
    const ready = {
      ...x.body,
      action: 'ready_for_pickup',
      requestId: crypto.randomUUID(),
    };
    const send = (list: unknown) =>
      x.api.POST(
        post(x.path, { ...ready, checklist: list }, x.actorId),
        x.context,
      );
    for (const missing of [
      checklist,
      { ...expected, optional: ['Unrelated'] },
      { ...expected, optional: ['Use a ribbon', 'Use a ribbon'] },
    ])
      assert.equal((await send(missing)).status, 409);
    const finished = { ...expected, optional: [] };
    const response = await send(finished);
    assert.equal(response.status, 200, await response.clone().text());
    const audit = f.sqlite
      .prepare(
        "SELECT next_json AS data FROM audit_logs WHERE action='order.seller.ready_for_pickup' AND request_id=?",
      )
      .get(ready.requestId)!;
    assert.deepEqual(JSON.parse(String(audit.data)).checklist, finished);
  } finally {
    f.dispose();
  }
});
