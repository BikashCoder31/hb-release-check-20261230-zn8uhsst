import assert from 'node:assert/strict';
import test from 'node:test';
import { packingMedia } from './helpers/fulfilment-fixture';
import { warehouseFixture } from './helpers/warehouse-inventory-fixture';
import { createCustomerReturnRequest } from '../lib/db/repositories/returns';
import { saveControl } from '../lib/control-centre/management';
import { readControl } from '../lib/control-centre/access';
import {
  parseRule,
  type Feature,
  type Rule,
} from '../lib/control-centre/features';
import { calendarDefaults, printDefaults } from '../lib/control-centre/packing';
import { evaluateResponseClock } from '../lib/orders/response-clock';
import { processOrderResponseFollowup } from '../lib/orders/response-followup';
import { currentResponseNotice } from '../lib/orders/response-notifications';
import { packingHelp } from '../lib/orders/packing-help';
import { runParcelTools, type ParcelPreview } from '../lib/orders/parcel-tools';
import { packingBatchFixture } from './helpers/parcel-tools-fixture';
import {
  fixture,
  state,
  post,
} from './helpers/cancellation-fulfillment-fixture';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { photosForPacking } from '../lib/orders/packing-photos';
import { saveSellerDispatchPhoto } from '../lib/orders/seller-dispatch-evidence';
import { getSellerProof } from '../lib/sellers/proof-storage';
import { transitionSellerFulfillment } from '../lib/db/repositories/fulfillment';

const hour = 3600000;
const shop = { userId: 'user-a', authSubject: 'user-a', sellerId: 'seller-a' };
const approval =
  "INSERT INTO user_roles(user_id,role,assigned_at) VALUES('staff','super_admin',2)";
async function save(
  db: D1Database,
  key: Feature,
  fields: Partial<Rule>,
  starts: number | null = null,
  author = 'owner',
  approver = 'staff',
) {
  const current = (await readControl(db, key)).setting;
  await saveControl(db, author, {
    key,
    starts,
    currentStart: current.planned?.at ?? null,
    revision: current.revision,
    reason: 'Test the new shop policy on a fictional order.',
    rule: { ...current.rule, mode: 'on', ...fields },
  });
  if (
    ['packingPhotos', 'assistedPacking'].includes(key) &&
    fields.mode !== 'paused'
  ) {
    const pending = await db
      .prepare('SELECT value FROM marketplace_settings WHERE `key`=?')
      .bind('control-review:' + key)
      .first<{ value: string }>();
    assert.equal(
      (await readControl(db, key)).setting.revision,
      current.revision,
    );
    await saveControl(db, approver, {
      key,
      id: JSON.parse(pending!.value).id,
      decision: 'approve',
      reason: 'Checked the shop and operation in this isolated fixture.',
    });
  }
}

void test('Nepal calendar counts working time once across overlapping holds and protects original limits on holidays', () => {
  const releasedAt = Date.parse('2026-12-29T08:30:00+05:45');
  const calendar = {
    ...calendarDefaults,
    opens: 9,
    closes: 17,
    codReminder: 1,
    codEscalation: 4,
  };
  const input = { releasedAt, cash: true, calendar, holds: [] };
  assert.equal(
    evaluateResponseClock({ ...input, now: releasedAt + hour }).reminderDue,
    false,
  );
  assert.equal(
    evaluateResponseClock({ ...input, now: releasedAt + hour * 1.5 })
      .reminderDue,
    true,
  );
  const holds = [0, 0.5].map((offset) => ({
    startedAt: releasedAt + (1 + offset) * hour,
    endedAt: releasedAt + 2 * hour,
    reason: 'safety',
    preventsPreparation: true,
  }));
  assert.equal(
    evaluateResponseClock({ ...input, holds, now: releasedAt + hour * 2.5 })
      .reminderDue,
    true,
  );
  assert.equal(
    evaluateResponseClock({ ...input, holds, now: releasedAt + hour * 2 })
      .reminderDue,
    false,
  );
  const holiday = {
    ...input,
    calendar: { ...calendar, holidays: ['2026-12-29'] },
  };
  assert.equal(
    evaluateResponseClock({ ...holiday, now: releasedAt + hour * 4 })
      .reminderDue,
    false,
  );
  assert.equal(
    evaluateResponseClock({ ...holiday, now: releasedAt + hour * 6 })
      .reminderDue,
    true,
  );
  assert.equal(
    evaluateResponseClock({ ...holiday, now: releasedAt + hour * 12 })
      .escalationDue,
    true,
  );
  const base = { mode: 'on', shops: [], checks: [] };
  assert.throws(() =>
    parseRule('preparationCalendar', {
      ...base,
      calendar: { ...calendar, holidays: ['2027-02-30'] },
    }),
  );
  assert.throws(() =>
    parseRule('packingSlips', {
      ...base,
      printing: { ...printDefaults, copies: 6 },
    }),
  );
  assert.throws(() => parseRule('packingPhotos', { ...base, photoRupees: 0 }));
  assert.throws(() =>
    parseRule('bulkPreparation', { ...base, preparationLimit: 30 }),
  );
});
void test('paid order gets a single early reminder and escalation, queued work respects pause, mandatory staff follow-up and hold history survive', async (t) => {
  const f = await fixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  const shopId = String(f.rows[0].sellerId);
  const owner = String(
    f.sqlite
      .prepare(
        "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
      )
      .get()!.user_id,
  );
  await saveControl(f.db, owner, {
    key: 'preparationCalendar',
    revision: null,
    currentStart: null,
    starts: null,
    reason: 'Check early paid order reminders.',
    rule: {
      mode: 'selected',
      shops: [shopId],
      checks: [],
      calendar: { ...calendarDefaults, paidReminder: 1, paidEscalation: 3 },
    },
  });
  f.setClock(f.releasedAt + hour);
  assert.equal((await processOrderResponseFollowup(f.db)).reminders, 1);
  assert.equal((await processOrderResponseFollowup(f.db)).reminders, 0);
  const id = String(
    f.sqlite
      .prepare("SELECT id FROM order_response_events WHERE kind='reminder'")
      .get()!.id,
  );
  assert.equal(await currentResponseNotice(f.db, id), true);
  f.setClock(f.releasedAt + 3 * hour);
  assert.equal((await processOrderResponseFollowup(f.db)).escalations, 1);
  assert.equal(await currentResponseNotice(f.db, id), false);
  const late = String(
    f.sqlite
      .prepare("SELECT id FROM order_response_events WHERE kind='escalation'")
      .get()!.id,
  );
  assert.equal(await currentResponseNotice(f.db, late), true);
  const current = (await readControl(f.db, 'preparationCalendar')).setting;
  await saveControl(f.db, owner, {
    key: 'preparationCalendar',
    revision: current.revision,
    currentStart: null,
    starts: null,
    reason: 'Return to original limits.',
    rule: { ...current.rule, mode: 'paused', shops: [] },
  });
  assert.equal(await currentResponseNotice(f.db, late), false);
  f.setClock(f.releasedAt + 24 * hour);
  assert.equal((await processOrderResponseFollowup(f.db)).checkpoints, 1);
});

void test('only confirmed orders start together, an old preview cannot override a change, and retry never repeats a status event', async (t) => {
  const f = await packingBatchFixture(),
    db = f.database;
  t.after(() => f.dispose());
  const call = (action: string, revision?: string) =>
    runParcelTools(db, shop, {
      action,
      paper: 'start',
      orderIds: [f.orderId, f.secondId],
      ...(revision ? { revision } : {}),
    }) as Promise<ParcelPreview>;
  await assert.rejects(call('preview'), /each order/);
  await save(db, 'bulkPreparation', { mode: 'selected', shops: ['seller-a'] });
  const preview = await call('preview');
  assert.equal(preview.rows.filter(Boolean).length, 2);
  await save(db, 'packingSlips', {
    printing: {
      ...printDefaults,
      language: 'ne',
      size: 'thermal',
      copies: 2,
      giftCard: true,
      handover: true,
    },
  });
  await assert.rejects(call('prepare', preview.revision), /changed/);
  const fresh = await call('preview');
  assert.equal(fresh.rows[0]?.slip.printing?.copies, 2);
  assert.equal((await call('prepare', fresh.revision)).started, 2);
  assert.equal((await call('prepare', fresh.revision)).started, 2);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) n FROM order_item_status_events WHERE to_status='packing'",
      )
      .get()!.n,
    2,
  );
  assert.deepEqual((await call('preview')).rows, [null, null]);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT fulfillment_status status FROM order_items WHERE seller_id='seller-b'",
      )
      .get()!.status,
    'confirmed',
  );
});

void test('a packing retry returns just the saved count after a smaller limit or pause, only for the same owner and order list', async (t) => {
  const f = await packingBatchFixture();
  t.after(() => f.dispose());
  const db = f.database;
  await save(db, 'bulkPreparation', { preparationLimit: 3 });
  const preview = {
    action: 'preview',
    paper: 'start',
    orderIds: [f.orderId, f.secondId, 'unavailable'],
  };
  const { revision } = await runParcelTools(db, shop, preview);
  const request = { ...preview, action: 'prepare', revision };
  const receipt = { kind: 'preview', revision, rows: [], started: 2 };
  assert.deepEqual(await runParcelTools(db, shop, request), receipt);
  await save(db, 'bulkPreparation', { preparationLimit: 2 });
  await assert.rejects(runParcelTools(db, shop, preview), /fewer orders/);
  assert.deepEqual(await runParcelTools(db, shop, request), receipt);
  await save(db, 'packingSlips', { mode: 'paused' });
  await assert.rejects(runParcelTools(db, shop, preview), /each order/);
  await assert.rejects(runParcelTools(db, shop, {
    ...request, revision: '0'.repeat(64),
  }), /each order/);
  await assert.rejects(runParcelTools(db, shop, {
    ...request, orderIds: [f.orderId],
  }), /changed/);
  await assert.rejects(runParcelTools(db, { ...shop, sellerId: 'seller-b' }, request), /changed/);
  await assert.rejects(runParcelTools(db, { ...shop, authSubject: 'other' }, request), /changed/);
  assert.deepEqual(await runParcelTools(db, shop, request), receipt);
  f.sqlite.exec("UPDATE users SET status='disabled' WHERE id='user-a'");
  await assert.rejects(runParcelTools(db, shop, request), /changed/);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM order_item_status_events WHERE to_status='packing'").get()!.n, 2);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='order.seller.batch_start'").get()!.n, 1);
});

void test('shop can revoke permission while paused, another shop cannot grant access and staff can start the named order only once', async (t) => {
  const f = await commerceOrderFixture(true),
    db = f.database;
  state.db = db;
  t.after(async () => {
    state.db = null;
    await f.dispose();
  });
  const { POST } = await import('../app/api/orders/packing-help/route');
  const view = async (id: string) =>
    (
      await packingHelp(
        db,
        { role: id === 'user-a' ? 'seller' : 'staff', id, authSubject: id },
        f.orderId,
        'seller-a',
      )
    )?.view;
  const command = (id: string, action: string, revision: string) => {
    state.actor = id;
    return POST(
      post(
        '/api/orders/packing-help',
        { orderId: f.orderId, sellerId: 'seller-a', action, revision },
        id,
      ),
    );
  };
  assert.equal(await view('user-a'), undefined);
  await save(db, 'assistedPacking', {}, null, 'owner', 'owner');
  assert.equal((await view('user-a'))?.action, 'invite');
  f.sqlite.exec(approval);
  await save(db, 'assistedPacking', { mode: 'selected', shops: ['seller-a'] });
  const first = (await view('user-a'))!;
  assert.equal(first.action, 'invite');
  assert.equal((await command('user-b', 'invite', first.revision)).status, 403);
  assert.equal((await command('user-a', 'invite', first.revision)).status, 200);
  const staff = (await view('owner'))!;
  assert.equal(staff.action, 'start');
  await save(db, 'assistedPacking', { mode: 'paused', shops: [] });
  assert.equal((await command('owner', 'start', staff.revision)).status, 409);
  const pending = (await view('user-a'))!;
  assert.equal(pending.action, 'revoke');
  assert.equal(
    (await command('user-a', 'revoke', pending.revision)).status,
    200,
  );
  await save(db, 'assistedPacking', {});
  assert.equal((await command('owner', 'start', staff.revision)).status, 409);
  assert.equal(
    (await command('user-a', 'invite', (await view('user-a'))!.revision))
      .status,
    200,
  );
  const active = (await view('owner'))!;
  const result = await command('owner', 'start', active.revision);
  assert.equal(result.status, 200, await result.text());
  assert.equal((await command('owner', 'start', active.revision)).status, 409);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT fulfillment_status status FROM order_items WHERE seller_id='seller-a'",
      )
      .get()!.status,
    'packing',
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT fulfillment_status status FROM order_items WHERE seller_id='seller-b'",
      )
      .get()!.status,
    'confirmed',
  );
  assert.equal((await view('user-a'))!.history[0].actor, 'owner');
});
function packingImage() {
  const image = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgYGAAAAAEAAGjChXjAAAAAElFTkSuQmCC',
    'base64',
  );
  const file = new File([new Uint8Array(image)], 'example.png', {
    type: 'image/png',
  });
  return { image, file };
}

for (const required of [false, true]) {
  void test(`Warehouse handoff waits for seller readiness ${required ? 'at' : 'below'} the packing photo threshold`, async (t) => {
    const f = await warehouseFixture();
    t.after(() => {
      state.db = null;
      f.dispose();
    });
    const seller = {
      userId: 'registered-owner',
      authSubject: 'registered-owner',
      sellerId: 'registered',
    };
    const itemId = String(f.rows[0].id);
    await f.station();
    await f.setup('warehouseCustody');
    await f.setup('warehouseInventory');
    f.sqlite.exec(
      `INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at)
      VALUES ('staff','staff','staff@local.hastabazaar.test','Second reviewer','active',1,1);` +
        approval,
    );
    await save(
      f.db,
      'packingPhotos',
      {
        mode: 'selected',
        shops: [seller.sellerId],
        photoRupees: required ? 800 : 801,
      },
      null,
      'reviewer',
    );
    await f.send(await f.receive());
    await f.step('check');
    await f.step('stock', { placeId: (await f.read()).bins[0].id });
    await f.prepare('start_packing');
    await f.step('pick', { itemId });
    await f.step('pack');
    const photos = () =>
      photosForPacking(f.db, f.orderId, seller.sellerId, seller.userId);
    assert.deepEqual((await photos()).items, [itemId]);
    assert.deepEqual(
      (await photos()).needs,
      required ? [{ id: itemId, saved: false }] : [],
    );
    if (required) {
      await assert.rejects(f.prepare('ready_for_pickup'), /packing photo/);
      await assert.rejects(f.step('release'), /changed/);
      const { bucket, bindings } = packingMedia();
      await saveSellerDispatchPhoto(
        f.db,
        bucket,
        seller,
        {
          orderId: f.orderId,
          orderItemId: itemId,
          requestId: 'warehouse-photo',
          now: f.releasedAt,
        },
        packingImage().file,
        bindings,
      );
      assert.deepEqual((await photos()).needs, [{ id: itemId, saved: true }]);
    }
    // Only the warehouse's handoff hold may coexist with photo checks.
    f.sqlite
      .prepare(`INSERT INTO order_fulfillment_holds
      (id,order_item_id,reason,source_type,source_id,prevents_preparation,prevents_handoff,started_at,review_due_at)
      VALUES ('extra',?,'safety',?,'review',?,1,1,2)`)
      .run(
        itemId,
        required ? 'safety' : 'warehouse_inventory',
        required ? 0 : 1,
      );
    assert.deepEqual((await photos()).items, []);
    await assert.rejects(f.prepare('ready_for_pickup'), /packing photo/);
    f.sqlite.exec(
      "UPDATE order_fulfillment_holds SET ended_at=2, release_reason='Reviewed' WHERE id='extra'",
    );
    await f.prepare('ready_for_pickup');
    const held = () =>
      f.sqlite
        .prepare(
          'SELECT COUNT(*) AS n FROM order_fulfillment_holds WHERE order_item_id=? AND ended_at IS NULL',
        )
        .get(itemId)!.n;
    assert.equal(held(), 1);
    await f.step('release');
    assert.equal(held(), 0);
  });
}

void test('fragile and high-value photos use encrypted storage, correct scope and retry, unauthorized items never count', async (t) => {
  const f = await commerceOrderFixture(true),
    db = f.database;
  t.after(() => f.dispose());
  f.sqlite.exec(approval);
  state.db = db;
  state.actor = 'owner';
  t.after(() => {
    state.db = null;
  });
  const admin = await import('../app/api/admin/control-centre/route');
  const unavailable = await admin.POST(
    post(
      '/api/admin/control-centre',
      {
        key: 'packingPhotos',
        revision: null,
        starts: null,
        currentStart: null,
        password: 'isolated test',
        expectsReview: true,
        reason: 'Require a photo only if protected storage works.',
        rule: { mode: 'on', shops: [], checks: [], photoRupees: 100 },
      },
      'owner',
    ),
  );
  assert.equal(unavailable.status, 409, await unavailable.clone().text());
  assert.match(await unavailable.text(), /private storage/);
  assert.equal((await readControl(db, 'packingPhotos')).enabled, false);
  await save(db, 'packingPhotos', {
    mode: 'selected',
    shops: ['seller-a'],
    fragileCategories: ['cat'],
    photoRupees: 5000,
  });
  const input = {
    orderId: f.orderId,
    actorId: shop.userId,
    sellerId: shop.sellerId,
    note: 'Starting this parcel.',
    now: Date.now(),
  };
  await transitionSellerFulfillment(db, {
    ...input,
    action: 'start_packing',
    requestId: 'photo-start',
  });
  const ready = () =>
    transitionSellerFulfillment(db, {
      ...input,
      action: 'ready_for_pickup',
      requestId: 'photo-ready',
      packedParcelWeightGrams: 500,
    });
  await assert.rejects(ready(), /packing photo/);
  const { needs } = await photosForPacking(
    db,
    f.orderId,
    shop.sellerId,
    shop.userId,
  );
  assert.equal(needs.length, 1);
  await save(db, 'packingPhotos', {
    mode: 'selected',
    shops: ['seller-a'],
    fragileCategories: [],
    photoRupees: 161,
  });
  assert.equal(
    (await photosForPacking(db, f.orderId, shop.sellerId, shop.userId)).needs
      .length,
    0,
  );
  await save(db, 'packingPhotos', {
    mode: 'selected',
    shops: ['seller-a'],
    fragileCategories: [],
    photoRupees: 160,
  });
  await assert.rejects(ready(), /packing photo/);
  const target = {
    orderId: f.orderId,
    orderItemId: needs[0].id,
    requestId: 'upload-photo',
    now: Date.now(),
  };
  const { objects, bucket, bindings } = packingMedia();
  const { environmentIssue } =
    await import('../lib/control-centre/operational-setup');
  assert.match(
    (await environmentIssue(db, {}, 'packingPhotos'))!,
    /private storage/,
  );
  assert.equal(await environmentIssue(db, bindings, 'packingPhotos'), null);
  const { image, file } = packingImage();
  const upload = () =>
    saveSellerDispatchPhoto(db, bucket, shop, target, file, bindings);
  await assert.rejects(
    saveSellerDispatchPhoto(db, bucket, shop, target, file, {}),
    /unavailable/,
  );
  await assert.rejects(
    saveSellerDispatchPhoto(
      db,
      bucket,
      { userId: 'user-b', sellerId: 'seller-b', authSubject: 'user-b' },
      target,
      file,
      bindings,
    ),
    /not found/,
  );
  const saved = await upload();
  assert.equal((await upload()).replayed, true);
  const key = 'private/seller-dispatch-evidence/' + saved.id;
  assert.equal(objects.size, 1);
  assert.ok(!Buffer.from(objects.get(key)!.body).includes(image));
  const original = await getSellerProof(bindings, bucket, key, file.type);
  assert.deepEqual(
    Buffer.from(await new Response(original!.body).arrayBuffer()),
    image,
  );
  assert.equal(
    (await photosForPacking(db, f.orderId, shop.sellerId, shop.userId)).needs[0]
      .saved,
    true,
  );
  await ready();
  await save(db, 'packingPhotos', { mode: 'paused', shops: [] });
  await f.deliver();
  const claim = await createCustomerReturnRequest(db, {
    ...f.access,
    receiptTokenHash: null,
    orderItemId: needs[0].id,
    quantity: 1,
    reason: 'defective',
    requestedResolution: 'refund',
    detail: 'Review the fictional parcel and private evidence.',
    locale: 'en-NP',
    idempotencyKey: 'photo-claim-test',
    evidence: [],
    now: Date.now(),
  });
  Object.assign(state, { db, actor: 'owner', media: bindings });
  t.after(() => {
    Object.assign(state, { db: null, media: undefined });
  });
  const { GET } =
    await import('../app/api/admin/returns/[id]/dispatch-evidence/[photoId]/route');
  const get = (id: string) =>
    GET(
      new Request(
        'http://localhost:3018/api/admin/returns/' +
          id +
          '/dispatch-evidence/' +
          saved.id,
      ),
      { params: Promise.resolve({ id, photoId: saved.id }) },
    );
  assert.equal((await get('another-case')).status, 404);
  const result = await get(claim.id);
  assert.equal(
    result.status,
    200,
    result.status === 200 ? '' : await result.text(),
  );
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), image);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) n FROM audit_logs WHERE action='return.packing_photo.view'",
      )
      .get()!.n,
    1,
  );
});

void test('a scheduled pause during batch preparation rolls back every item, status and receipt', async (t) => {
  const f = await fixture();
  t.after(() => {
    state.db = null;
    f.dispose();
  });
  const seller = {
    sellerId: String(f.rows[0].sellerId),
    userId: 'registered-owner',
    authSubject: 'registered-owner',
  };
  const at = Date.now() + hour;
  const key = 'bulkPreparation';
  const common = {
    key,
    currentStart: null,
    reason: 'Check this time boundary.',
  };
  await saveControl(f.db, 'reviewer', {
    ...common,
    starts: null,
    revision: null,
    rule: { mode: 'on', shops: [], checks: [] },
  });
  const current = (await readControl(f.db, key)).setting;
  await saveControl(f.db, 'reviewer', {
    ...common,
    starts: at,
    revision: current.revision,
    rule: { ...current.rule, mode: 'paused' },
  });
  const args = { paper: 'start', orderIds: [f.orderId] };
  const first = await runParcelTools(f.db, seller, {
    ...args,
    action: 'preview',
  });
  f.sqlite.function('packing_pause', () => {
    f.setClock(at);
    return 1;
  });
  f.sqlite.exec(
    "CREATE TRIGGER pause_batch AFTER UPDATE OF fulfillment_status ON order_items WHEN NEW.fulfillment_status='packing' BEGIN SELECT packing_pause(); END",
  );
  await assert.rejects(
    runParcelTools(f.db, seller, {
      ...args,
      action: 'prepare',
      revision: first.revision,
    }),
    /changed/,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) n FROM order_items WHERE fulfillment_status='packing'",
      )
      .get()!.n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) n FROM audit_logs WHERE action='order.seller.batch_start'",
      )
      .get()!.n,
    0,
  );
  await assert.rejects(
    runParcelTools(f.db, seller, { ...args, action: 'preview' }),
    /each order/,
  );
});
