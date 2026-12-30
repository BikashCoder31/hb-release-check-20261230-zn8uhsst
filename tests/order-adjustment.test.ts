import assert from 'node:assert/strict';
import test from 'node:test';
import { post, state } from './helpers/cancellation-fulfillment-fixture';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import {
  cancellationPreview,
  cancelSelectedParcels,
} from '../lib/cancellation/repository';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { manualOrderFixture } from './helpers/manual-payment-fixture';
import { transitionSellerFulfillment } from '../lib/db/repositories/fulfillment';
import { retireCompanyAccount } from '../lib/payments/company-accounts';
import { confirmOfferStock } from '../lib/products/offer-inventory';
import { getBuyerOfferSet } from '../lib/products/public-offers';
import {
  adjustmentInbox,
  changeOrderAdjustment,
  expireOrderAdjustments,
  readOrderAdjustment,
} from '../lib/orders/order-adjustment';
import type { PackingActor } from '../lib/orders/packing-change';

const buyer = {
  role: 'customer',
  customer: { id: 'checkout-buyer', authSubject: 'checkout-buyer' },
  receiptTokenHash: null,
} as const;
const seller = { role: 'seller', id: 'user-a', authSubject: 'user-a' } as const;
const staff = { role: 'staff', id: 'owner', authSubject: 'owner' } as const;
const preview = {
  action: 'preview',
  quantity: 2,
  method: 'cod',
  previousId: null,
};
type Fixture = Awaited<ReturnType<typeof commerceOrderFixture>>;
const controls = async (
  db: D1Database,
  mode: string = 'selected',
  starts: number | null = null,
  responseHours?: number,
  allowMultiShop = false,
) => {
  const { setting } = await readControl(db, 'orderAdjustments');
  await saveControl(db, 'owner', {
    key: 'orderAdjustments',
    revision: setting.revision,
    currentStart: setting.planned?.at ?? null,
    starts,
    reason: 'Check replacement in an isolated fixture.',
    rule: {
      mode,
      shops: mode === 'selected' ? ['seller-a'] : [],
      checks: [],
      allowMultiShop,
      ...(responseHours === undefined ? {} : { responseHours }),
    },
  });
};

async function setQuantityLimit(
  db: D1Database,
  itemQuantity: number,
  mode: 'on' | 'paused' = 'on',
  starts: number | null = null,
) {
  const { setting } = await readControl(db, 'cartLimits');
  await saveControl(db, 'owner', {
    key: 'cartLimits',
    revision: setting.revision,
    currentStart: setting.planned?.at ?? null,
    starts,
    reason: 'Check the quantity limit on a replacement order.',
    rule: { ...setting.rule, mode, itemQuantity },
  });
}

function harness(f: Fixture) {
  assert.ok(
    f.sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  const db = f.database,
    order = f.placed.orderNumber;
  const read = (actor: PackingActor = buyer) =>
    readOrderAdjustment(db, order, actor);
  const send = (who: PackingActor, input: Record<string, unknown>) =>
    changeOrderAdjustment(db, order, who, { sellerId: 'seller-a', ...input });
  const ask = async (plan = preview) => {
    const { quote } = await send(buyer, plan);
    assert.ok(quote);
    const cmd = { ...plan, action: 'ask', stamp: quote.stamp };
    await send(buyer, cmd);
    await send(buyer, cmd);
    return quote;
  };
  const agree = async () => {
    const cmd = { action: 'offer', previousId: (await read())!.previousId };
    await send(seller, cmd);
    await send(seller, cmd);
    const view = (await read())!;
    return {
      action: 'confirm',
      previousId: view.previousId,
      stamp: view.quote!.stamp,
      accepted: true,
    };
  };
  const sql = (query: string) => f.sqlite.prepare(query).all();
  const stock = () =>
    Number(sql('select inventory_quantity n from products')[0].n);
  const holds = () =>
    sql(
      'select source_type from order_fulfillment_holds where ended_at is null',
    ).map((r) => r.source_type);
  return { db, read, send, ask, agree, sql, stock, holds };
}

void test('Shop approval then buyer confirmation reprices, releases once and preserves the old receipt', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, send, ask, agree, sql, stock, holds } = harness(f);
    assert.equal(await read(), null);
    await assert.rejects(send(buyer, preview), /paused/);
    await controls(db);
    const docs = sql(
      'SELECT document_number,snapshot_json FROM order_documents',
    );
    const carts = sql('select id from carts');
    f.sqlite.exec('UPDATE products SET price_paisa=105000');
    const q = await ask();
    assert.equal(q.unit, 105000);
    assert.equal(q.total, 225000);
    assert.deepEqual(holds(), ['order_adjustment']);
    assert.equal(stock(), 9);
    for (const actor of [buyer, seller, staff])
      assert.equal((await adjustmentInbox(db, actor)).length, 1);
    const shop = await read(seller);
    assert.ok(shop);
    assert.deepEqual(shop.quote, { quantity: 2, unit: 105000, method: 'cod' });
    await assert.rejects(
      transitionSellerFulfillment(db, {
        orderId: f.orderId,
        sellerId: 'seller-a',
        actorId: 'user-a',
        requestId: 'hold-check',
        action: 'start_packing',
        note: 'Check the change hold.',
        now: Date.now(),
      }),
      /holds/,
    );
    await assert.rejects(
      f.operate('assign', {
        method: 'courier',
        courierName: 'Fictional Courier',
        trackingCode: 'FIXTURE',
      }),
      /packing request/,
    );
    assert.equal(shop.originalTotal, undefined);
    const confirm = await agree();
    await assert.rejects(send(staff, confirm));
    await assert.rejects(send(seller, confirm));
    await assert.rejects(send(buyer, { ...confirm, accepted: false }));
    await assert.rejects(send(buyer, { ...confirm, total: 1 }));
    await assert.rejects(send(buyer, { ...confirm, stamp: '0'.repeat(64) }));
    const placed = await send(buyer, confirm);
    assert.ok(placed.replacement);
    assert.deepEqual(await send(buyer, confirm), placed);
    assert.equal(stock(), 8);
    assert.deepEqual(holds(), []);
    assert.deepEqual(sql('select id from carts'), carts);
    assert.deepEqual(
      sql('select status,amount_paisa from payments order by amount_paisa').map(
        (r) => [r.status, r.amount_paisa],
      ),
      [
        ['cancelled', 0],
        ['pending', 225000],
      ],
    );
    assert.equal(sql('select id from order_cancellation_events').length, 1);
    assert.equal(sql('select id from orders').length, 2);
    assert.equal(
      sql('select id from order_policy_acceptances').length > 1,
      true,
    );
    assert.deepEqual(
      f.sqlite
        .prepare(
          'select document_number,snapshot_json from order_documents where order_id=?',
        )
        .all(f.orderId),
      docs,
    );
    const old = f.sqlite
      .prepare('select grand_total_paisa, status from orders where id=?')
      .get(f.orderId)!;
    assert.equal(old.grand_total_paisa, 115000);
    assert.equal(old.status, 'cancelled');
    await controls(db, 'paused');
    assert.equal((await read())!.replacement, placed.replacement);
    assert.deepEqual(await send(buyer, confirm), placed);
  } finally {
    await f.dispose();
  }
});

void test('the current cart limit closes stale changes without disturbing the original order or blocking withdrawal', async (t) => {
  const f = await commerceOrderFixture();
  t.after(() => f.dispose());
  const { db, read, send, ask, agree, sql, stock, holds } = harness(f);
  await controls(db);
  const q = (await send(buyer, preview)).quote!;
  const original = sql('SELECT status,amount_paisa FROM payments');
  const documents = sql('SELECT snapshot_json FROM order_documents');
  await setQuantityLimit(db, 1);
  assert.equal((await read())!.quantityLimit, 1);
  assert.match((await read())!.blocked!, /limit is 1/);
  await assert.rejects(send(buyer, preview), /limit is 1/);
  await assert.rejects(
    send(buyer, { ...preview, action: 'ask', stamp: q.stamp }),
    /limit is 1/,
  );
  assert.deepEqual(holds(), []);
  await setQuantityLimit(db, 1, 'paused');
  assert.equal((await read())!.quantityLimit, 10);
  await ask();
  const previousId = (await read())!.previousId;
  await setQuantityLimit(db, 1);
  assert.match((await read(seller))!.blocked!, /limit is 1/);
  await assert.rejects(
    send(seller, { action: 'offer', previousId }),
    /limit is 1/,
  );
  await setQuantityLimit(db, 2);
  const confirm = await agree();
  await setQuantityLimit(db, 1);
  assert.match((await read())!.blocked!, /limit is 1/);
  await assert.rejects(send(buyer, confirm), /limit is 1/);
  assert.deepEqual(holds(), ['order_adjustment']);
  await send(buyer, { action: 'withdraw', previousId: confirm.previousId });
  assert.deepEqual(holds(), []);
  assert.equal(stock(), 9);
  assert.deepEqual(sql('SELECT status,amount_paisa FROM payments'), original);
  assert.deepEqual(sql('SELECT snapshot_json FROM order_documents'), documents);
  assert.equal(sql('SELECT id FROM orders').length, 1);
});

void test('a scheduled cart limit taking effect during a change request rolls back the hold and request together', async (t) => {
  const f = await commerceOrderFixture();
  t.after(() => f.dispose());
  const { db, read, send, sql, holds, stock } = harness(f);
  await controls(db);
  const at = Date.now() + 3600000;
  await setQuantityLimit(db, 1, 'on', at);
  const q = (await send(buyer, preview)).quote!;
  let writes = 0;
  const delayed = {
    prepare: db.prepare.bind(db),
    batch: async (statements: D1PreparedStatement[]) => {
      if (++writes === 2)
        f.sqlite.function('strftime', { varargs: true }, (...args) =>
          String(args[0]) === '%s'
            ? String(Math.floor(at / 1000))
            : ((at % 60000) / 1000).toFixed(3).padStart(6, '0'),
        );
      return db.batch(statements);
    },
  } as D1Database;
  await assert.rejects(
    changeOrderAdjustment(delayed, f.placed.orderNumber, buyer, {
      ...preview,
      action: 'ask',
      sellerId: 'seller-a',
      stamp: q.stamp,
    }),
    /changed/,
  );
  assert.equal((await read())!.quantityLimit, 1);
  assert.equal((await read())!.action, null);
  assert.deepEqual(holds(), []);
  assert.equal(stock(), 9);
  assert.equal(sql('SELECT id FROM orders').length, 1);
});

void test('A late ledger failure rolls back checkout, stock and cancellation together', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, send, ask, agree, sql, stock, holds } = harness(f);
    await controls(db);
    await ask();
    const confirm = await agree();
    f.sqlite.exec(
      `CREATE TEMP TRIGGER fail_after_checkout BEFORE INSERT ON order_response_events WHEN NEW.case_state='confirm' AND NEW.source_key LIKE 'order-adjustment:%' BEGIN SELECT RAISE(ABORT,'late failure'); END;`,
    );
    await assert.rejects(send(buyer, confirm));
    assert.equal(stock(), 9);
    assert.deepEqual(holds(), ['order_adjustment']);
    assert.equal(sql('select id from orders').length, 1);
    assert.equal(sql('select id from order_cancellation_events').length, 0);
    assert.equal(
      sql('select amount_paisa from payments')[0].amount_paisa,
      115000,
    );
    assert.equal((await read())!.action, 'offer');
    await send(buyer, { action: 'withdraw', previousId: confirm.previousId });
    assert.deepEqual(holds(), []);
  } finally {
    await f.dispose();
  }
});

void test('Price changes, shortage, other holds, expired approval and stale customer requests cannot replace orders', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, ask, agree, send, sql, holds } = harness(f);
    await controls(db);
    await assert.rejects(send(buyer, { ...preview, quantity: 10 }));
    await assert.rejects(send(buyer, { ...preview, quantity: 1.2 }));
    await assert.rejects(send(buyer, { ...preview, method: 'manual_bank' }));
    await ask();
    const confirm = await agree();
    f.sqlite.exec('UPDATE products SET price_paisa=150000');
    await assert.rejects(send(buyer, confirm), /price/);
    f.sqlite.exec(
      'UPDATE products SET price_paisa=100000,inventory_quantity=1',
    );
    await assert.rejects(send(buyer, confirm), /stock/);
    f.sqlite.exec(`UPDATE products SET inventory_quantity=9;
    INSERT INTO order_fulfillment_holds(id,order_item_id,reason,source_type,source_id,prevents_preparation,prevents_handoff,started_at,review_due_at)
      SELECT 'existing',id,'ownership','warehouse_custody','warehouse',1,1,1,9000000000000 FROM order_items;`);
    await assert.rejects(send(buyer, confirm), /no longer/);
    const at = (await read())!.expires! + 10;
    f.sqlite.function('strftime', { varargs: true }, (...args) =>
      String(args[0]) === '%s'
        ? String(Math.floor(at / 1000))
        : ((at % 60000) / 1000).toFixed(3).padStart(6, '0'),
    );
    await expireOrderAdjustments(db, 10);
    await expireOrderAdjustments(db, 10);
    assert.deepEqual(holds(), ['warehouse_custody']);
    assert.equal((await read())!.action, 'expire');
    await assert.rejects(send(buyer, confirm));
    assert.equal(sql('select id from orders').length, 1);
  } finally {
    await f.dispose();
  }
});

void test('Direct mistakes and a scheduled pause protect existing orders and allow Super Admin release', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, send, ask, holds } = harness(f);
    await controls(db);
    await ask();
    const previousId = (await read())!.previousId;
    const offer = { action: 'offer', previousId };
    assert.equal(await read({ ...seller, authSubject: 'another-shop' }), null);
    await assert.rejects(
      send({ ...buyer, customer: null, receiptTokenHash: 'receipt' }, preview),
    );
    await assert.rejects(send({ ...seller, id: 'wrong' }, offer));
    await assert.rejects(send(staff, offer));
    await assert.rejects(send(seller, { ...offer, sellerId: 'wrong' }));
    const at = Date.now() + 3600000;
    await controls(db, 'paused', at);
    f.sqlite.function('strftime', { varargs: true }, (...args) =>
      String(args[0]) === '%s'
        ? String(Math.floor((at + 2000) / 1000))
        : '00.000',
    );
    // Let the schedule take effect between the service read and the SQL guard.
    await assert.rejects(send(seller, offer), /paused|request changed/);
    state.db = db;
    state.actor = 'checkout-buyer';
    const { POST } =
      await import('../app/orders/[orderNumber]/adjustment/route');
    const request = post(
      '/orders/' + f.placed.orderNumber + '/adjustment',
      {
        role: 'customer',
        sellerId: 'seller-a',
        action: 'withdraw',
        previousId,
      },
      'wrong',
    );
    const response = await POST(request, {
      params: Promise.resolve({ orderNumber: f.placed.orderNumber }),
    });
    assert.ok([401, 403, 409].includes(response.status));
    assert.deepEqual(holds(), ['order_adjustment']);
    await send(staff, { action: 'decline', previousId });
    assert.deepEqual(holds(), []);
    assert.equal((await read())?.action, 'decline');
  } finally {
    state.db = null;
    await f.dispose();
  }
});

// The bank path starts with untouched COD. A verified company receiving account
// and the native manual checkout must issue a new unpaid balance and deadline.
// Neither a paid order nor an existing bank instruction is converted in place.
void test('An approved bank account permits a payment-only change for the same exact option', async () => {
  const f = await manualOrderFixture({ method: 'cod' });
  try {
    const { db } = f,
      order = f.order.orderNumber,
      sellerId = 'registered';
    const customer = {
      ...buyer,
      customer: { id: 'customer', authSubject: 'customer' },
    };
    const shop = {
      role: 'seller',
      id: 'registered-owner',
      authSubject: 'registered-owner',
    } as const;
    const read = () => readOrderAdjustment(db, order, customer);
    const send = (who: PackingActor, input: Record<string, unknown>) =>
      changeOrderAdjustment(db, order, who, { sellerId, ...input });
    const stock = async () =>
      (await getBuyerOfferSet(db, f.productId, 'customer'))!.offers.map((o) => [
        o.id,
        o.available,
      ]);
    const before = await stock();
    await saveControl(db, 'reviewer', {
      key: 'orderAdjustments',
      revision: null,
      currentStart: null,
      starts: null,
      reason: 'Check a single published option with a bank account.',
      rule: { mode: 'selected', shops: [sellerId], checks: [] },
    });
    assert.ok((await read())!.bank);
    const missingCutoff = {
      prepare: (sql: string) => {
        if (sql.includes('w.strict_cutoff_at'))
          throw new Error('The optional payment cutoff is missing.');
        return db.prepare(sql);
      },
    } as D1Database;
    assert.equal(
      (await readOrderAdjustment(missingCutoff, order, customer))!.bank,
      false,
    );
    assert.match((await read())!.name, /Medium/);
    const plan = { ...preview, method: 'manual_bank', quantity: 1 };
    const { quote } = await send(customer, plan);
    assert.ok(quote);
    await send(customer, { ...plan, action: 'ask', stamp: quote.stamp });
    await send(shop, {
      action: 'offer',
      previousId: (await read())!.previousId,
    });
    const { replacement } = await send(customer, {
      action: 'confirm',
      previousId: (await read())!.previousId,
      stamp: quote.stamp,
      accepted: true,
    });
    assert.ok(replacement);
    assert.deepEqual(await stock(), before);
    const fresh = f.sqlite
      .prepare(
        `select o.status,o.payment_status,p.amount_paisa,i.account_version_id,w.deadline_at
      from orders o join payments p on p.order_id=o.id join company_payment_instructions i on i.order_id=o.id
      join manual_payment_cutoffs w on w.order_id=o.id where p.provider='manual_bank'`,
      )
      .get()!;
    assert.equal(fresh.status, 'placed');
    assert.equal(fresh.payment_status, 'unpaid');
    assert.equal(fresh.amount_paisa, quote.total);
    assert.equal(fresh.account_version_id, f.accountVersionId);
    assert.ok(Number(fresh.deadline_at) > f.now);
    assert.match(
      (await readOrderAdjustment(db, replacement, customer))!.blocked!,
      /support/,
    );
    await assert.rejects(
      changeOrderAdjustment(db, replacement, customer, {
        ...preview,
        sellerId,
      }),
    );
  } finally {
    f.dispose();
  }
});

void test('A normal cancellation releases the request and retires the old approval', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, ask, agree, send, stock, holds } = harness(f);
    await controls(db);
    await ask();
    const confirm = await agree();
    const plan = await cancellationPreview(db, f.access, ['seller-a']);
    await cancelSelectedParcels(db, f.access, {
      sellerIds: ['seller-a'],
      fingerprint: plan.fingerprint,
      requestId: 'separate-cancellation',
      note: 'Keep the ordinary cancellation choice.',
      now: Date.now(),
    });
    assert.deepEqual(holds(), []);
    assert.equal(stock(), 10);
    assert.equal(await read(), null);
    assert.equal(await read(seller), null);
    assert.equal((await read(staff))?.cancelledSeparately, true);
    assert.deepEqual(await adjustmentInbox(db, seller), []);
    await assert.rejects(send(buyer, confirm));
    assert.equal(stock(), 10);
  } finally {
    await f.dispose();
  }
});

void test('the approved response window binds a fresh preview, one hold and the original deadline through both decisions', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, send, ask, agree, holds, sql } = harness(f);
    await controls(db);
    const before = (await send(buyer, preview)).quote!;
    assert.equal(before.responseHours, 24);
    await controls(db, 'selected', null, 3);
    assert.equal((await read())!.responseHours, 3);
    await assert.rejects(
      send(buyer, { ...preview, action: 'ask', stamp: before.stamp }),
      /price|terms/,
    );
    assert.deepEqual(holds(), []);
    const quote = await ask();
    assert.equal(quote.responseHours, 3);
    const event = sql(
      "SELECT created_at,expires_at FROM order_response_events WHERE case_state='ask'",
    )[0];
    const held = sql(
      "SELECT started_at,review_due_at FROM order_fulfillment_holds WHERE source_type='order_adjustment'",
    )[0];
    assert.equal(
      Number(event.expires_at) - Number(event.created_at),
      3 * 3600000,
    );
    assert.equal(held.review_due_at, event.expires_at);
    assert.equal(held.started_at, event.created_at);
    await controls(db, 'selected', null, 1);
    for (const actor of [buyer, seller, staff]) {
      const pending = await read(actor);
      assert.equal(pending!.expires, event.expires_at);
      assert.equal(pending!.responseHours, 3);
    }
    const confirm = await agree();
    assert.equal((await read())!.expires, event.expires_at);
    const placed = await send(buyer, confirm);
    assert.ok(placed.replacement);
    await controls(db, 'paused');
    const history = await read(staff);
    assert.equal(history?.replacement, placed.replacement);
    assert.equal(
      history?.staffReplacementId,
      sql("SELECT id FROM orders WHERE status='confirmed'")[0].id,
    );
    assert.deepEqual(
      history?.staffHistory?.map((e) => e.action),
      ['confirm', 'offer', 'ask'],
    );
    assert.equal((await read())?.staffReplacementId, undefined);
    assert.equal(await read(seller), null);
    assert.deepEqual(await send(buyer, confirm), placed);
  } finally {
    await f.dispose();
  }
});

void test('a reply window change during submit rolls back the entire request and stale retries cannot reopen a withdrawn hold', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, send, holds, stock, sql } = harness(f);
    await controls(db, 'selected', null, 2);
    const first = (await send(buyer, preview)).quote!;
    const ask = {
      ...preview,
      action: 'ask',
      stamp: first.stamp,
      sellerId: 'seller-a',
    };
    const carts = sql('select id from carts');
    let writes = 0;
    const delayed = {
      prepare: db.prepare.bind(db),
      batch: async (statements: D1PreparedStatement[]) => {
        if (++writes === 2) await controls(db, 'selected', null, 5);
        return db.batch(statements);
      },
    } as D1Database;
    await assert.rejects(
      changeOrderAdjustment(delayed, f.placed.orderNumber, buyer, ask),
      /changed/,
    );
    assert.equal((await read())!.responseHours, 5);
    assert.deepEqual(holds(), []);
    assert.deepEqual(sql('select id from carts'), carts);
    const fresh = { ...ask, stamp: (await send(buyer, preview)).quote!.stamp };
    await send(buyer, fresh);
    const current = (await read())!.previousId;
    await controls(db, 'paused');
    await assert.rejects(
      send(seller, { action: 'offer', previousId: current }),
      /paused/,
    );
    const withdraw = { action: 'withdraw', previousId: current };
    await send(buyer, withdraw);
    await send(buyer, withdraw);
    await send(buyer, fresh);
    assert.equal((await read())?.action, 'withdraw');
    assert.equal((await read(staff))?.action, 'withdraw');
    assert.deepEqual(holds(), []);
    assert.equal(stock(), 9);
    assert.equal(sql('select id from orders').length, 1);
    assert.equal(
      sql(
        "select id from order_response_events where source_key like 'order-adjustment:%'",
      ).length,
      2,
    );
  } finally {
    await f.dispose();
  }
});

void test('bank retirement and no independently available option stock leave the old COD payment and reservation intact', async () => {
  const f = await manualOrderFixture({ method: 'cod' });
  try {
    const customer = {
      ...buyer,
      customer: { id: 'customer', authSubject: 'customer' },
    };
    const shop = {
      role: 'seller',
      id: 'registered-owner',
      authSubject: 'registered-owner',
    } as const;
    const { db } = f,
      order = f.order.orderNumber;
    await saveControl(db, 'reviewer', {
      key: 'orderAdjustments',
      revision: null,
      currentStart: null,
      starts: null,
      reason: 'Check a published option with limited stock.',
      rule: {
        mode: 'selected',
        shops: ['registered'],
        checks: [],
        responseHours: 1,
      },
    });
    const send = (actor: PackingActor, input: Record<string, unknown>) =>
      changeOrderAdjustment(db, order, actor, {
        sellerId: 'registered',
        ...input,
      });
    const read = () => readOrderAdjustment(db, order, customer);
    const before = f.sqlite
      .prepare(
        'SELECT amount_paisa,status,provider FROM payments WHERE order_id=?',
      )
      .get(f.orderId);
    const stock = () =>
      f.sqlite
        .prepare(
          "SELECT revision,available,reserved FROM offer_stock WHERE offer_id='medium'",
        )
        .get()!;
    const setStock = async (available: number) =>
      confirmOfferStock(
        db,
        {
          actorId: 'registered-owner',
          requestId: crypto.randomUUID(),
          expectedRevision: String(stock().revision),
          now: Date.now(),
        },
        {
          offerId: 'medium',
          available,
          independentStockConfirmed: true,
          reason: 'Recounted the current sample variant allocation.',
        },
      );
    const initial = stock();
    const choice = { ...preview, quantity: 1, method: 'manual_bank' };
    await setStock(0);
    await assert.rejects(send(customer, choice), /stock|price/);
    assert.equal(stock().reserved, initial.reserved);
    await setStock(Number(initial.available));
    const quote = (await send(customer, choice)).quote!;
    await send(customer, { ...choice, action: 'ask', stamp: quote.stamp });
    await send(shop, {
      action: 'offer',
      previousId: (await read())!.previousId,
    });
    const versionId = f.accountVersionId;
    const revision = f.sqlite
      .prepare(
        'SELECT revision FROM company_payment_account_versions WHERE id=?',
      )
      .get(versionId)!.revision;
    await retireCompanyAccount(
      db,
      {
        actorId: 'reviewer',
        requestId: 'retire-before-change',
        expectedRevision: String(revision),
        now: Date.now(),
      },
      {
        versionId,
        reason: 'Retire this fictional receiving account before confirmation.',
      },
    );
    const previousId = (await read())!.previousId;
    assert.match((await read())!.blocked!, /Bank transfer is unavailable/);
    await assert.rejects(
      send(customer, {
        action: 'confirm',
        previousId,
        stamp: quote.stamp,
        accepted: true,
      }),
      /payment method|price/,
    );
    assert.deepEqual(
      f.sqlite
        .prepare(
          'SELECT amount_paisa,status,provider FROM payments WHERE order_id=?',
        )
        .get(f.orderId),
      before,
    );
    assert.equal(stock().reserved, initial.reserved);
    assert.equal(
      f.sqlite
        .prepare('SELECT COUNT(*) n FROM company_payment_instructions')
        .get()!.n,
      0,
    );
    await send(customer, { action: 'withdraw', previousId });
    assert.equal((await read())!.bank, false);
  } finally {
    f.dispose();
  }
});

void test('a stock count change during request or shop reply cannot create or advance a hold', async () => {
  const f = await commerceOrderFixture();
  try {
    const { db, read, send, holds, stock } = harness(f);
    await controls(db);
    const q = (await send(buyer, preview)).quote!;
    const ask = {
      ...preview,
      action: 'ask',
      stamp: q.stamp,
      sellerId: 'seller-a',
    };
    const race = () => {
      let writes = 0;
      return {
        prepare: db.prepare.bind(db),
        batch: async (statements: D1PreparedStatement[]) => {
          if (++writes === 2)
            f.sqlite.prepare('UPDATE products SET inventory_quantity=1').run();
          return db.batch(statements);
        },
      } as D1Database;
    };
    await assert.rejects(
      changeOrderAdjustment(race(), f.placed.orderNumber, buyer, ask),
      /changed/,
    );
    assert.deepEqual(holds(), []);
    assert.equal(stock(), 1);
    f.sqlite.prepare('UPDATE products SET inventory_quantity=9').run();
    await send(buyer, ask);
    const previousId = (await read())!.previousId;
    await assert.rejects(
      changeOrderAdjustment(race(), f.placed.orderNumber, seller, {
        sellerId: 'seller-a',
        previousId,
        action: 'offer',
      }),
      /changed/,
    );
    assert.equal((await read())!.action, 'ask');
    assert.deepEqual(holds(), ['order_adjustment']);
    await send(buyer, { action: 'withdraw', previousId });
    assert.deepEqual(holds(), []);
    assert.equal(stock(), 1);
  } finally {
    await f.dispose();
  }
});

void test('A two-shop cash order replaces only the approved parcel and shows the retained balance before asking', async (t) => {
  const f = await commerceOrderFixture(true);
  t.after(() => f.dispose());
  const { db, ask, agree, send, sql, holds, read } = harness(f);
  await controls(db);
  await assert.rejects(send(buyer, preview), /paused/);
  await controls(db, 'selected', null, 3, true);
  const { readOrderAdjustments } =
    await import('../lib/orders/order-adjustment');
  const views = () => readOrderAdjustments(db, f.placed.orderNumber, buyer);
  assert.deepEqual(
    (await views()).map((view) => view.sellerId),
    ['seller-a'],
  );
  await assert.rejects(
    send(buyer, { ...preview, sellerId: 'seller-b' }),
    /paused/,
  );
  await assert.rejects(send(buyer, { ...preview, method: 'manual_bank' }));
  const original = sql(
    'SELECT document_number,snapshot_json FROM order_documents',
  );
  const quote = await ask();
  assert.deepEqual(holds(), ['order_adjustment']);
  assert.deepEqual(quote.retained, {
    total: 23500,
    subtotal: 7500,
    delivery: 15000,
    fee: 1000,
  });
  assert.equal(quote.total, 48000);
  assert.equal((await read(seller))?.quote?.retained, undefined);
  const cmd = await agree();
  await controls(db, 'selected', null, 3, false);
  await assert.rejects(send(buyer, cmd), /paused/);
  assert.deepEqual(holds(), ['order_adjustment']);
  await controls(db, 'selected', null, 3, true);
  const answer = await send(buyer, cmd);
  assert.ok(answer.replacement);
  assert.deepEqual(await send(buyer, cmd), answer);
  assert.deepEqual(holds(), []);
  assert.equal((await read())!.replacement, answer.replacement);
  assert.deepEqual(
    sql('SELECT status,amount_paisa FROM payments ORDER BY amount_paisa').map(
      (r) => [r.status, r.amount_paisa],
    ),
    [
      ['pending', 23500],
      ['pending', 48000],
    ],
  );
  assert.deepEqual(
    sql('SELECT id,inventory_quantity FROM products ORDER BY id').map((r) => [
      r.id,
      r.inventory_quantity,
    ]),
    [
      ['product-a', 8],
      ['product-b', 9],
    ],
  );
  assert.deepEqual(
    sql(
      'SELECT seller_id,cod_due_paisa FROM shipping_jobs j JOIN shipping_parcels p ON p.shipping_job_id=j.id ORDER BY seller_id',
    ).map((r) => [r.seller_id, r.cod_due_paisa]),
    [
      ['seller-a', 0],
      ['seller-b', 23500],
    ],
  );
  assert.deepEqual(
    f.sqlite
      .prepare(
        'SELECT document_number,snapshot_json FROM order_documents WHERE order_id=?',
      )
      .all(f.orderId),
    original,
  );
});

void test('another shop starting work or an invalid cash split blocks a mixed replacement and leaves withdrawal available', async (t) => {
  const f = await commerceOrderFixture(true);
  t.after(() => f.dispose());
  const { db, ask, agree, send, sql, holds, read } = harness(f);
  await controls(db, 'selected', null, 3, true);
  const due = f.sqlite.prepare(
    "UPDATE shipping_parcels SET cod_due_paisa=cod_due_paisa+? WHERE shipping_job_id IN (SELECT id FROM shipping_jobs WHERE seller_id='seller-b')",
  );
  due.run(1);
  await assert.rejects(send(buyer, preview), /no longer available/);
  due.run(-1);
  await ask();
  const confirm = await agree();
  const prior = sql('SELECT order_id,amount_paisa,status FROM payments');
  f.sqlite.exec(
    "UPDATE order_items SET fulfillment_status='packing' WHERE seller_id='seller-b'",
  );
  await assert.rejects(send(buyer, confirm), /no longer available/);
  assert.deepEqual(holds(), ['order_adjustment']);
  assert.deepEqual(
    sql('SELECT order_id,amount_paisa,status FROM payments'),
    prior,
  );
  await send(buyer, {
    action: 'withdraw',
    previousId: (await read())!.previousId,
  });
  assert.deepEqual(holds(), []);
  assert.equal(sql('SELECT id FROM orders').length, 1);
});
