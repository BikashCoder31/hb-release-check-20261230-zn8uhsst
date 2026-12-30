import assert from 'node:assert/strict';
import test from 'node:test';
import {
  origin,
  fixture,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { saveControl } from '../lib/control-centre/management';
import {
  changePacking,
  readPackingChanges,
} from '../lib/orders/packing-change';

async function requestSlip(id: string, intended = state.actor, query = '') {
  const { GET } =
    await import('../app/api/seller/orders/[id]/packing-slip/route');
  return GET(
    new Request(
      origin +
        '/api/seller/orders/' +
        encodeURIComponent(id) +
        '/packing-slip' +
        query,
      { headers: { 'X-Hastabazaar-Actor': intended } },
    ),
    { params: Promise.resolve({ id }) },
  );
}

void test('released bank order slip keeps saved options, hides payment and address, and checks holds, the confirmed instruction and scheduled stop each time', async () => {
  const f = await fixture();
  try {
    const db = f.db,
      order = f.order.orderNumber,
      sellerId = String(f.rows[0].sellerId);
    const actor = String(
      f.sqlite
        .prepare(
          "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
        )
        .get()!.user_id,
    );
    const at = Date.now() + 900000;
    await saveControl(db, actor, {
      key: 'packingSlips',
      revision: null,
      currentStart: null,
      starts: at,
      reason: 'Pause printing for a scheduled update.',
      rule: { mode: 'paused', shops: [], checks: [] },
    });
    state.actor = 'registered-owner';
    const current = () => requestSlip(f.orderId);
    const first = await current();
    assert.equal(first.status, 200);
    assert.match(first.headers.get('Cache-Control') ?? '', /no-store/);
    // A generated SKU or order number can contain "FEE". Check the whole
    // public projection, including the saved identifiers and nested fields.
    const sku = f.sqlite
      .prepare(
        "SELECT json_extract(snapshot_json,'$.sku') AS sku FROM order_item_offer_snapshots WHERE order_item_id=?",
      )
      .get(f.rows[0].id)?.sku;
    assert.ok(typeof sku === 'string' && sku.length > 0);
    assert.deepEqual(await first.json(), {
      printing: {
        size: 'A4',
        copies: 1,
        language: 'en',
        giftCard: false,
        handover: false,
      },
      orderNumber: order,
      lines: [
        {
          name: 'Fictional new cup',
          sku,
          quantity: 1,
          offer: {
            sku,
            selection: [{ name: 'Size', value: 'Medium' }],
            baseUnit: 'piece',
            unitsPerOffer: 1,
            legacySelectionUnknown: false,
          },
        },
      ],
      instructions: [],
    });
    assert.equal((await requestSlip(f.orderId, 'customer')).status, 403);
    assert.equal(
      (await requestSlip(f.orderId, state.actor, '?sellerId=other')).status,
      400,
    );
    const buyer = {
      role: 'customer' as const,
      customer: { id: 'customer', authSubject: 'customer' },
      receiptTokenHash: null,
    };
    const seller = {
      role: 'seller' as const,
      id: state.actor,
      authSubject: state.actor,
    };
    const previous = async () =>
      (await readPackingChanges(db, order, buyer)).get(sellerId)!.previous!.id;
    const totalPaisa = f.order.grandTotalPaisa;
    await changePacking(db, order, buyer, {
      sellerId,
      previousId: null,
      action: 'ask',
      choice: 'paper',
      totalPaisa,
    });
    assert.equal((await current()).status, 404);
    await changePacking(db, order, seller, {
      sellerId,
      previousId: await previous(),
      action: 'offer',
    });
    assert.equal((await current()).status, 404);
    await changePacking(db, order, buyer, {
      sellerId,
      previousId: await previous(),
      action: 'confirm',
      totalPaisa,
    });
    assert.match(
      await (await current()).text(),
      /Customer request · Use paper/,
    );
    f.setClock(at);
    assert.equal((await current()).status, 404);
    assert.equal(
      f.sqlite
        .prepare('SELECT fulfillment_status FROM order_items WHERE order_id=?')
        .get(f.orderId)?.fulfillment_status,
      'confirmed',
    );
    state.actor = 'customer';
    assert.equal((await current()).status, 403);
  } finally {
    state.db = null;
    f.dispose();
  }
});

void test('a two-shop order never exposes another shop on a slip and closes printing at handoff', async () => {
  const f = await commerceOrderFixture(true);
  try {
    state.db = f.database;
    const get = () => requestSlip(f.orderId);
    state.actor = 'user-b';
    const text = await (await get()).text();
    assert.match(text, /Craft B/);
    assert.doesNotMatch(text, /Craft A|Fictional Buyer|Kathmandu|SKU-A/);
    await saveControl(f.database, 'owner', {
      key: 'packingSlips',
      revision: null,
      currentStart: null,
      starts: null,
      reason: 'Use slips at one shop only.',
      rule: { mode: 'selected', shops: ['seller-a'], checks: [] },
    });
    assert.equal((await get()).status, 404);
    state.actor = 'user-a';
    assert.match(await (await get()).text(), /Craft A/);
    await f.deliver();
    assert.equal((await get()).status, 404);
  } finally {
    state.db = null;
    await f.dispose();
  }
});
