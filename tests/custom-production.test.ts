import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cancellationPreview,
  cancelSelectedParcels,
} from '../lib/cancellation/repository';
import { customProductionStatus } from '../lib/orders/custom-production-status';
import { actionableOrderFixture } from './helpers/order-response-fixture';
import { saveQuestion } from '../lib/products/question-actions';
import {
  inbox,
  questionCard,
  type QuestionActor,
} from '../lib/products/question-source';
import { expireProductionRequests } from '../lib/products/custom-work';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';

const customer: QuestionActor = { role: 'customer', id: 'customer' };
const maker: QuestionActor = {
  role: 'seller',
  id: 'registered-owner',
  sellerId: 'registered',
};
async function fixture(madeToOrder = true) {
  const f = await actionableOrderFixture({ madeToOrder });
  try {
    const { sqlite, db } = f;
    const id = crypto.randomUUID();
    const item = f.rows[0].id;
    function line() {
      return sqlite
        .prepare(
          'SELECT quantity, line_total_paisa, fulfillment_status FROM order_items WHERE id=?',
        )
        .get(item);
    }
    const source = await questionCard(db, f.productId, customer.id);
    assert.ok(source?.quotes);
    const current = async (actor = customer) =>
      (await inbox(db, actor, 1)).items.find((entry) => entry.id === id)!;
    const save = async (
      actor: QuestionActor,
      action: string,
      payload: Record<string, unknown> = {},
    ) => {
      const revision =
        action === 'ask' ? null : (await current(actor)).revision;
      const body = {
        role: actor.role,
        id,
        revision,
        requestId: crypto.randomUUID(),
        action,
        ...(action.startsWith('work.') ? { confirmed: true } : {}),
        ...payload,
      };
      await saveQuestion(db, actor, body);
      return body;
    };
    const change = async (
      mode: 'selected' | 'off' = 'selected',
      shops = ['registered'],
      responseHours = 24,
    ) => {
      const key = 'customProduction';
      const { setting } = await readControl(db, key);
      await saveControl(db, 'reviewer', {
        key,
        revision: setting.revision,
        currentStart: null,
        starts: null,
        rule: {
          mode,
          shops: mode === 'off' ? [] : shops,
          checks: [],
          responseHours,
        },
        reason: 'Custom production on a fictional paid order.',
      });
    };
    await save(customer, 'ask', {
      product: f.productId,
      version: source.version,
      quantity: 1,
      message: 'Please use blue paint around the cup.',
      topic: 'custom',
    });
    await save(maker, 'answer', {
      reply: 'Blue paint is available at the same price.',
      estimate: 800,
      pair: null,
    });
    const offer = () =>
      save(maker, 'work.offer', { spec: 'One blue line along the top rim.' });
    return { ...f, save, current, change, item, line, offer };
  } catch (error) {
    f.dispose();
    throw error;
  }
}
void test('an ordinary product can have a price estimate but cannot accept custom production', async (t) => {
  const f = await fixture(false);
  t.after(f.dispose);
  await f.change();
  assert.equal((await f.current(maker)).production, undefined);
  await assert.rejects(f.offer(), /paused|changed/);
  assert.equal(
    f.sqlite
      .prepare(
        'SELECT made_to_order_snapshot AS custom FROM order_items WHERE id=?',
      )
      .get(f.item)?.custom,
    0,
  );
});
void test('custom work needs a matching paid item and two people. Changes, holds, retries and inspection survive a pause', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const { save, offer, change, current, sqlite, db, item } = f;
  const original = f.line();
  await assert.rejects(offer, /paused/);
  await change('selected', ['registered']);
  await offer();
  assert.equal((await current(maker)).production?.choices, undefined);
  assert.equal(
    sqlite
      .prepare(
        'SELECT made_to_order_snapshot AS custom FROM order_items WHERE id=?',
      )
      .get(item)?.custom,
    1,
  );
  assert.equal((await current()).production?.choices?.[0].amount, 80000);
  await assert.rejects(
    save(customer, 'work.link', { item: 'other' }),
    /paid item/,
  );
  await assert.rejects(
    save(customer, 'work.link', { item, confirmed: false }),
    /confirm/,
  );
  const attempt = await save(customer, 'work.link', { item });
  await saveQuestion(db, customer, attempt);
  const count = () =>
    sqlite
      .prepare(
        "SELECT count(*) AS total FROM order_fulfillment_holds WHERE ended_at IS NULL AND source_type='custom_production'",
      )
      .get()!.total;
  assert.equal(count(), 1);
  const packingStatus = () => customProductionStatus(db, f.orderId);
  assert.deepEqual(await packingStatus(), {
    waiting: 1,
    started: 0,
    deadline: (await current()).production!.work!.agreed!.deadline,
  });
  assert.equal(await customProductionStatus(db, 'unrelated-order'), null);
  assert.throws(
    () =>
      sqlite
        .prepare(
          "UPDATE order_items SET fulfillment_status='packing' WHERE id=?",
        )
        .run(item),
    /held/,
  );
  await assert.rejects(save(customer, 'work.start'));
  const accepted = await save(maker, 'work.start');
  await saveQuestion(db, maker, accepted);
  assert.deepEqual(await packingStatus(), {
    waiting: 0,
    started: 1,
    deadline: null,
  });
  await save(customer, 'work.change', {
    spec: 'Use two thin blue lines instead.',
  });
  await assert.rejects(save(customer, 'work.accept'));
  await assert.rejects(save(maker, 'work.quality'));
  await change('off');
  await save(maker, 'work.accept');
  assert.equal(
    (await current()).production?.work?.design,
    'Use two thin blue lines instead.',
  );
  await assert.rejects(
    save(maker, 'work.change', { spec: 'Use red lines instead.' }),
    /paused/,
  );
  await save(maker, 'work.quality');
  await assert.rejects(save(customer, 'work.pass'));
  await save(maker, 'work.redo');
  await save(maker, 'work.quality');
  const passed = await save(maker, 'work.pass');
  await saveQuestion(db, maker, passed);
  assert.equal(count(), 0);
  assert.equal(await packingStatus(), null);
  assert.deepEqual(f.line(), original);
  assert.equal((await current()).production?.work?.stage, 'checked');
  assert.equal(
    (await inbox(db, { id: 'reviewer', role: 'staff' }, 1)).items.length,
    0,
  );
});
void test('an earlier design keeps its reply time, pause stops a new start and a suggestion can be withdrawn by its author', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  await f.change('selected', ['registered'], 3);
  await f.offer();
  await f.change('selected', ['registered'], 1);
  const before = Date.now();
  await f.save(customer, 'work.link', { item: f.item });
  const deadline = (await f.current()).production!.work!.agreed!.deadline;
  assert.ok(
    deadline >= before + 3 * 3600000 && deadline <= Date.now() + 3 * 3600000,
  );
  await f.change('off');
  assert.equal((await f.current(maker)).production?.open, false);
  await assert.rejects(f.save(maker, 'work.start'), /paused/);
  await f.change();
  await f.save(maker, 'work.start');
  await f.save(customer, 'work.change', { spec: 'A blue handle too, please.' });
  await assert.rejects(f.save(maker, 'work.retract'));
  await f.change('off');
  const retracted = await f.save(customer, 'work.retract');
  await saveQuestion(f.db, customer, retracted);
  const work = (await f.current()).production?.work;
  assert.equal(work?.stage, 'making');
  assert.equal(work?.pending, undefined);
  assert.equal(work?.changes, 0);
  await assert.rejects(f.save(maker, 'work.accept'));
  await f.save(maker, 'work.quality');
  await f.save(maker, 'work.pass');
});
void test('cancelling a linked bank order retires its custom work hold and prevents later work', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  await f.change();
  await f.offer();
  await f.save(customer, 'work.link', { item: f.item });
  const sellerIds = ['registered'];
  const orderNumber = f.order.orderNumber;
  const buyer = { customerId: customer.id, orderNumber };
  const staff = { actorId: 'reviewer', orderNumber };
  const requestId = 'cancel-with-custom-work';
  const note = 'Buyer no longer needs this item.';
  const plan = await cancellationPreview(f.db, buyer, sellerIds);
  await cancelSelectedParcels(f.db, buyer, {
    sellerIds,
    requestId,
    note,
    fingerprint: plan.fingerprint,
    now: Date.now(),
  });
  const decision = await cancellationPreview(f.db, staff, sellerIds);
  await cancelSelectedParcels(f.db, staff, {
    sellerIds,
    requestId: 'approved-cancellation',
    reviewId: requestId,
    note,
    fingerprint: decision.fingerprint,
    now: Date.now(),
  });
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM order_fulfillment_holds WHERE source_type='custom_production' AND ended_at IS NULL",
      )
      .get()?.count,
    0,
  );
  assert.equal(await customProductionStatus(f.db, f.orderId), null);
  assert.equal((await f.current()).production?.work?.stage, 'closed');
  await assert.rejects(f.save(maker, 'work.start'));
});
void test('an unanswered custom request expires without changing the order or releasing other holds', async (t) => {
  const f = await fixture();
  t.after(f.dispose);
  const { item, sqlite, db } = f;
  await f.change();
  await f.offer();
  await f.save(customer, 'work.link', { item });
  const deadline = (await f.current()).production!.work!.agreed!.deadline;
  sqlite
    .prepare(
      "INSERT INTO order_fulfillment_holds(id,order_item_id,reason,source_type,source_id,prevents_preparation,prevents_handoff,started_at,review_due_at) VALUES('keep',?,'safety','safety','other',1,1,1,2)",
    )
    .run(item);
  f.setClock(deadline);
  await expireProductionRequests(db, 1);
  await expireProductionRequests(db, 1);
  assert.equal((await f.current()).production?.work?.stage, 'expired');
  assert.equal(
    sqlite
      .prepare("SELECT ended_at FROM order_fulfillment_holds WHERE id='keep'")
      .get()!.ended_at,
    null,
  );
  await assert.rejects(f.save(maker, 'work.start'));
});
