import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { publishedOfferFixture } from './helpers/public-offer-fixture';
import { saveControl } from '../lib/control-centre/management';
import { readControl } from '../lib/control-centre/access';
import { listBusinessActivity } from '../lib/db/repositories/business-activity';
import { searchSystemRecords } from '../lib/operations/system-records';
import { saveQuestion } from '../lib/products/question-actions';
import {
  inbox,
  questionCard,
  type QuestionActor,
} from '../lib/products/question-source';
import type { Topic } from '../lib/products/question-contract';

void test('private questions cannot submit as a page search before the browser is ready', async () => {
  const links = registerHooks({
    resolve(specifier, context, next) {
      return specifier === 'next/link'
        ? { shortCircuit: true, url: "data:text/javascript,export default 'a'" }
        : next(specifier, context);
    },
  });
  const { ProductQuestions } = await import('../components/commerce/product-questions')
    .finally(() => links.deregister());
  const html = renderToStaticMarkup(createElement(ProductQuestions, {
    actor: 'customer',
    card: { productId: 'cup', version: 'one', quotes: true, own: false, approved: ['wrapYes1'] },
    signIn: '/login',
  }));
  assert.match(html, /Can I ask for gift wrapping/);
  assert.doesNotMatch(html, /name="message"|name="quantity"|name="topic"/);
});

const customer: QuestionActor = { role: 'customer', id: 'customer' };
const seller: QuestionActor = {
  role: 'seller',
  id: 'registered-owner',
  sellerId: 'registered',
};
const staff: QuestionActor = { role: 'staff', id: 'reviewer' };
const other: QuestionActor = { role: 'customer', id: 'another-buyer' };
async function fixture() {
  const f = await publishedOfferFixture();
  const { sqlite, db, productId } = f;
  assert.ok(
    sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  sqlite.exec(`INSERT INTO users(id,email,display_name,status,created_at,updated_at) VALUES ('another-buyer','other@local.hastabazaar.test','Another buyer','active',1,1);
 INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('another-buyer','customer',1);
 INSERT OR IGNORE INTO user_roles(user_id,role,assigned_at) VALUES ('registered-owner','customer',1);`);
  const card = await questionCard(db, productId, customer.id);
  assert.ok(card);
  async function change(
    key: 'productQuestions' | 'productQuotes' | 'publicProductAnswers',
    mode: string,
    starts: number | null = null,
  ) {
    const { setting } = await readControl(db, key, seller.sellerId);
    await saveControl(db, 'reviewer', {
      key,
      revision: setting.revision,
      currentStart: setting.planned?.at ?? null,
      starts,
      rule: {
        mode,
        checks: [],
        shops: mode === 'selected' ? [seller.sellerId] : [],
      },
      reason: 'Try a private fictional product enquiry.',
    });
  }
  const question = (topic: Topic = 'question') => ({
    action: 'ask',
    role: 'customer',
    id: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    revision: null,
    product: productId,
    version: card.version,
    topic,
    quantity: topic === 'question' ? 1 : 4,
    message: 'This fictional order is for my sister.',
  });
  const current = async (actor: QuestionActor, thread?: string) => {
    const { items } = await inbox(db, actor, 1);
    return thread ? items.filter((item) => item.id === thread)[0] : items[0];
  };
  const step = async (
    actor: QuestionActor,
    action: string,
    extra: Record<string, unknown> = {},
    thread?: string,
  ) => {
    const prev = await current(actor, thread);
    return {
      action,
      role: actor.role,
      id: prev.id,
      revision: prev.revision,
      requestId: crypto.randomUUID(),
      ...extra,
    };
  };
  const publicView = () => questionCard(db, productId, null);
  const racing = (before: () => Promise<void> | void) =>
    ({
      prepare: db.prepare.bind(db),
      async batch(statements: D1PreparedStatement[]) {
        await before();
        return db.batch(statements);
      },
    }) as D1Database;
  return { ...f, change, question, current, step, publicView, racing };
}
const answer = {
  reply: 'A private note from this shop.',
  pair: 'wrapYes1',
  estimate: null,
};
void test('only a separate fixed answer reaches moderation and the visitor. Customer and seller can stop sharing without erasing history', async () => {
  const f = await fixture();
  try {
    const { db, question, current, step, publicView, change, sqlite } = f;
    const request = question();
    await saveQuestion(db, customer, request);
    await saveQuestion(db, customer, request);
    assert.equal((await inbox(db, seller, 1)).items.length, 1);
    assert.equal(await current(other), undefined);
    assert.equal(await current(staff), undefined);
    assert.ok(!(await publicView())?.approved.length);
    const draft = await step(seller, 'answer', answer);
    await assert.rejects(
      saveQuestion(db, seller, { ...draft, pair: 'contact private person' }),
      /public answers/,
    );
    await assert.rejects(
      saveQuestion(db, { ...seller, sellerId: 'another-shop' }, draft),
      /account/,
    );
    await saveQuestion(db, seller, draft);
    const consent = await step(customer, 'consent');
    await assert.rejects(saveQuestion(db, other, consent), /account/);
    await assert.rejects(
      saveQuestion(db, staff, { ...consent, role: 'staff', action: 'publish' }),
      /account/,
    );
    assert.equal(await current(staff), undefined);
    await saveQuestion(db, customer, consent);
    const safe = await current(staff);
    assert.equal(safe.status, 'pending');
    assert.doesNotMatch(
      JSON.stringify(safe),
      /sister|private note|registered-owner|quantity|estimate|customer/,
    );
    const approve = await step(staff, 'publish');
    await change('publicProductAnswers', 'off');
    await assert.rejects(saveQuestion(db, staff, approve), /cannot be shared/);
    await change('publicProductAnswers', 'on');
    await saveQuestion(db, staff, approve);
    const moderation = sqlite
      .prepare(
        "SELECT command_result_json AS details FROM audit_logs WHERE subject_type='product_question' AND actor_id='reviewer'",
      )
      .get();
    assert.ok(moderation);
    assert.doesNotMatch(
      String(moderation.details),
      /sister|private note|quantity|estimate/,
    );
    const visible = await publicView();
    assert.deepEqual(visible?.approved, ['wrapYes1']);
    assert.doesNotMatch(
      JSON.stringify(visible),
      /sister|private note|registered-owner|customer|reviewer|message|quantity|estimate/,
    );
    assert.ok(!JSON.stringify(visible).includes(request.id));
    assert.deepEqual(
      await listBusinessActivity(
        db,
        { role: 'super_admin' },
        { type: 'product_question' },
      ),
      [],
    );
    assert.deepEqual(
      (
        await searchSystemRecords(db, 'reviewer', {
          type: 'action',
          environment: 'test',
          reference: request.id,
        })
      ).records,
      [],
    );
    await change('productQuestions', 'off');
    assert.equal(await publicView(), null);
    await saveQuestion(db, customer, await step(customer, 'withdraw'));
    await change('productQuestions', 'on');
    await saveQuestion(db, staff, approve);
    assert.deepEqual((await publicView())?.approved, []);
    assert.equal((await current(seller)).status, 'withdrawn');
    assert.equal((await current(customer)).reply, answer.reply);
    assert.equal(
      sqlite
        .prepare(
          "SELECT count(*) AS total FROM audit_logs WHERE subject_type='product_question'",
        )
        .get()?.total,
      5,
    );
  } finally {
    f.dispose();
  }
});
void test('shop pilot, quote controls, role boundaries, stale listing, concurrent pause and no financial side effects', async () => {
  const f = await fixture();
  try {
    const { db, question, change, step, racing, current, publicView, sqlite } =
      f;
    const facts = () =>
      ['orders', 'payments', 'cart_items', 'products', 'offer_stock'].map(
        (name) => sqlite.prepare('SELECT * FROM ' + name).all(),
      );
    const before = facts();
    const ask = question('bulk');
    await assert.rejects(
      saveQuestion(db, { role: 'customer', id: seller.id }, ask),
      /own shop/,
    );
    await assert.rejects(
      saveQuestion(db, customer, { ...ask, message: 'Contact 9840000001' }),
      /phone/,
    );
    await assert.rejects(
      saveQuestion(db, customer, { ...ask, quantity: 1 }),
      /whole/,
    );
    await assert.rejects(
      saveQuestion(db, customer, { ...ask, version: 'stale' }),
      /current product/,
    );
    await assert.rejects(
      saveQuestion(
        racing(() => change('productQuotes', 'off')),
        customer,
        ask,
      ),
      /changed/,
    );
    await assert.rejects(
      saveQuestion(db, customer, question('custom')),
      /paused/,
    );
    assert.equal((await publicView())?.quotes, false);
    await change('productQuotes', 'selected');
    assert.equal(
      (await readControl(db, 'productQuotes', 'other')).enabled,
      false,
    );
    await saveQuestion(db, customer, ask);
    await change('productQuestions', 'off');
    await assert.rejects(saveQuestion(db, customer, question()), /paused/);
    assert.equal((await current(seller)).quantity, 4);
    const response = await step(seller, 'answer', {
      ...answer,
      estimate: 3500,
    });
    await assert.rejects(saveQuestion(db, seller, response), /public answers/);
    await assert.rejects(
      saveQuestion(db, seller, { ...response, pair: null, estimate: -5 }),
      /whole amount/,
    );
    await saveQuestion(db, seller, { ...response, pair: null });
    assert.equal((await current(customer)).estimate, 3500);
    assert.equal(await current(staff), undefined);
    await assert.rejects(
      saveQuestion(db, customer, await step(customer, 'consent')),
      /account/,
    );
    assert.deepEqual(facts(), before);
  } finally {
    f.dispose();
  }
});
void test('ordinary staff cannot approve their own question and loss of permission or withdrawal wins a concurrent review', async () => {
  const f = await fixture();
  try {
    const { db, question, step, racing, current, publicView, sqlite } = f;
    await saveQuestion(db, customer, question());
    await saveQuestion(db, seller, await step(seller, 'answer', answer));
    await saveQuestion(db, customer, await step(customer, 'consent'));
    sqlite.exec(
      "INSERT INTO user_roles(user_id,role,assigned_at) VALUES('customer','admin',1)",
    );
    const self: QuestionActor = { role: 'staff', id: customer.id };
    assert.equal(await current(self), undefined);
    const approve = await step(staff, 'publish');
    await assert.rejects(saveQuestion(db, self, approve), /account/);
    await assert.rejects(
      saveQuestion(
        racing(() => {
          sqlite.exec("UPDATE users SET status='disabled' WHERE id='reviewer'");
        }),
        staff,
        approve,
      ),
      /changed/,
    );
    sqlite.exec("UPDATE users SET status='active' WHERE id='reviewer'");
    const withdraw = await step(seller, 'withdraw');
    await assert.rejects(
      saveQuestion(
        racing(() => saveQuestion(db, seller, withdraw)),
        staff,
        approve,
      ),
      /changed/,
    );
    assert.deepEqual((await publicView())?.approved, []);
    const starts = Date.now() + 60_000;
    await f.change('productQuestions', 'off', starts);
    assert.ok(await questionCard(db, f.productId, null, starts - 1));
    assert.equal(await questionCard(db, f.productId, null, starts), null);
    await assert.rejects(
      saveQuestion(db, customer, question(), starts),
      /paused/,
    );
  } finally {
    f.dispose();
  }
});

void test('Super Admin can moderate a fixed answer in their own conversation only after both parties agree', async (t) => {
  const f = await fixture();
  t.after(() => f.dispose());
  const { db, question, current, step, sqlite, publicView, racing } = f;
  sqlite.exec("INSERT INTO user_roles(user_id,role,assigned_at) VALUES('customer','super_admin',1),('registered-owner','admin',1)");
  const buyerStaff: QuestionActor = { role: 'staff', id: customer.id };
  const shopStaff: QuestionActor = { role: 'staff', id: seller.id };
  await saveQuestion(db, customer, question());
  await saveQuestion(db, seller, await step(seller, 'answer', answer));
  assert.equal(await current(buyerStaff), undefined);
  const consent = await step(customer, 'consent');
  await assert.rejects(saveQuestion(db, buyerStaff, { ...consent, role: 'staff', action: 'publish' }), /account/);
  await saveQuestion(db, customer, consent);
  const approve = await step(buyerStaff, 'publish');
  assert.equal(await current(shopStaff), undefined);
  await assert.rejects(saveQuestion(db, shopStaff, approve), /account/);
  assert.doesNotMatch(JSON.stringify(await current(buyerStaff)), /sister|private note|quantity|estimate/);
  await assert.rejects(saveQuestion(racing(() => {
    sqlite.exec("UPDATE user_roles SET role='admin' WHERE user_id='customer' AND role='super_admin'");
  }), buyerStaff, approve), /changed/);
  assert.deepEqual((await publicView())?.approved, []);
  sqlite.exec("UPDATE user_roles SET role='super_admin' WHERE user_id='registered-owner' AND role='admin'");
  await saveQuestion(db, shopStaff, approve);
  await saveQuestion(db, shopStaff, approve);
  assert.deepEqual((await publicView())?.approved, ['wrapYes1']);
  await saveQuestion(db, customer, await step(customer, 'withdraw'));
  await saveQuestion(db, shopStaff, approve);
  assert.deepEqual((await publicView())?.approved, []);
});

void test('conflicting public answers cannot both be approved, and custom work stays private even with an estimate', async () => {
  const f = await fixture();
  try {
    const { db, question, step, publicView, current } = f;
    // Distinct conversations can change within a millisecond. Follow the
    // selected thread ID even when the inbox order changes.
    for (const pair of ['careDry1', 'careWash1']) {
      const inquiry = question();
      await saveQuestion(db, customer, inquiry);
      await saveQuestion(
        db,
        seller,
        await step(seller, 'answer', { ...answer, pair }, inquiry.id),
      );
      await saveQuestion(
        db,
        customer,
        await step(customer, 'consent', {}, inquiry.id),
      );
      const approval = await step(staff, 'publish', {}, inquiry.id);
      if (pair === 'careDry1') await saveQuestion(db, staff, approval);
      else {
        await assert.rejects(
          saveQuestion(db, staff, approval),
          /different answer/,
        );
        await saveQuestion(
          db,
          staff,
          await step(staff, 'reject', {}, inquiry.id),
        );
        assert.equal((await current(customer, inquiry.id)).status, 'rejected');
      }
    }
    assert.deepEqual((await publicView())?.approved, ['careDry1']);
    const custom = question('custom');
    await saveQuestion(db, customer, custom);
    await saveQuestion(
      db,
      seller,
      await step(
        seller,
        'answer',
        { ...answer, pair: null, estimate: 2750 },
        custom.id,
      ),
    );
    assert.equal((await current(customer, custom.id)).estimate, 2750);
    assert.equal((await current(customer, custom.id)).topic, 'custom');
    assert.equal(await current(staff, custom.id), undefined);
    assert.equal((await current(staff)).topic, 'question');
    assert.deepEqual((await publicView())?.approved, ['careDry1']);
  } finally {
    f.dispose();
  }
});
