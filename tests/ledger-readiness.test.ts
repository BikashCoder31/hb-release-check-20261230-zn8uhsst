import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { ledgerReadiness } from '../lib/operations/ledger-readiness';
import { reviewPostingReady } from '../lib/incentives/review-reward-funding';
import {
  claimReviewPoints,
  reviewOffer,
} from '../lib/incentives/review-rewards';
import { conversionLedgerReady } from '../lib/managed-commerce/conversion-payment';
import { changeConversion } from '../lib/managed-commerce/conversion';
import { saveConversionFees } from '../lib/managed-commerce/upgrade-fees';
import {
  conversionBank,
  conversionFixture,
} from './helpers/conversion-fixture';
import { reviewRewardFixture } from './helpers/review-rewards-fixture';

// Measure the actual combined guards, including their other business checks.
function measure(t: TestContext, db: D1Database) {
  const guards: string[] = [];
  const tracked = {
    prepare(sql: string) {
      if (sql.includes(' AS ledger)')) guards.push(sql);
      return db.prepare(sql);
    },
    batch: db.batch.bind(db),
  } as D1Database;
  t.after(() => {
    assert.ok(guards.length);
    const bindings = Math.max(
      ...guards.map((sql) => sql.split('?').length - 1),
    );
    const bytes = Math.max(...guards.map((sql) => Buffer.byteLength(sql)));
    t.diagnostic(
      `Largest combined guard uses ${bindings} bindings and ${bytes} SQL bytes.`,
    );
    assert.ok(bindings <= 100 && bytes < 100000);
  });
  return tracked;
}

void test('an unreadable catalogue cannot enable either ledger', async () => {
  for (const dialect of ['sqlite', 'mariadb']) {
    const db = {
      dialect,
      prepare() {
        throw new Error('metadata unavailable');
      },
    } as unknown as D1Database;
    for (const key of ['fees', 'reviews'] as const)
      assert.equal(await ledgerReadiness(db, key), 'unavailable');
    assert.equal(await conversionLedgerReady(db), false);
    assert.equal(await reviewPostingReady(db), false);
  }
});

void test('review funding detects incomplete and changed definitions and rejects a change during a claim', async (t) => {
  const f = await reviewRewardFixture();
  t.after(f.dispose);
  const { sqlite } = f;
  const db = measure(t, f.db);
  const state = () => ledgerReadiness(db, 'reviews');
  assert.equal(await state(), 'absent');
  assert.equal(await ledgerReadiness(db, 'fees'), 'absent');
  sqlite.exec(
    'BEGIN; CREATE VIEW seller_conversion_ledger_v1 AS SELECT 1 AS ready;',
  );
  assert.equal(await ledgerReadiness(db, 'fees'), 'partial');
  assert.equal(await state(), 'absent');
  sqlite.exec('ROLLBACK');
  await f.install();
  assert.equal(await state(), 'ready');
  assert.equal(await ledgerReadiness(db, 'fees'), 'absent');
  for (const [operation, status] of [
    // The four replacement guards alone mean installation has started.
    ['DROP TABLE review_points_awards', 'partial'],
    ['DROP INDEX review_points_day', 'partial'],
    ['DROP TRIGGER loyalty_day_update_guard', 'partial'],
    ['ALTER TABLE review_points_awards ADD COLUMN other INTEGER', 'changed'],
    [
      'DROP INDEX review_points_history; CREATE INDEX review_points_history ON review_points_awards(created_at,id)',
      'changed',
    ],
    [
      `CREATE TRIGGER extra_post AFTER INSERT ON review_points_awards BEGIN SELECT 1; END`,
      'changed',
    ],
  ]) {
    sqlite.exec('BEGIN; ' + operation);
    assert.equal(await state(), status, operation);
    assert.equal(await reviewPostingReady(db), false);
    sqlite.exec('ROLLBACK');
  }
  await f.configure();
  const reviewId = await f.submit('ready');
  await f.decide(reviewId);
  f.item('other');
  const award = () =>
    claimReviewPoints(db, {
      userId: 'customer',
      authSubject: 'customer',
      reviewId,
      requestId: 'retry',
      now: Date.now(),
    });
  const guard = String(
    sqlite
      .prepare("SELECT sql FROM sqlite_master WHERE name='review_points_guard'")
      .get()?.sql,
  );
  // Keep the name and every former marker, but change a case-sensitive value.
  const replaced = guard.replace(
    "p.status='published'",
    "p.status='PUBLISHED'",
  );
  assert.notEqual(guard, replaced);
  const change = (sql: string) =>
    sqlite.exec('DROP TRIGGER review_points_guard; ' + sql);
  change(guard.replace('BEFORE INSERT', 'before   insert'));
  assert.equal(await state(), 'ready');
  // An unrelated delete guard would not otherwise prevent an INSERT.
  const immutable = String(
    sqlite
      .prepare(
        "SELECT sql FROM sqlite_master WHERE name='review_points_no_delete'",
      )
      .get()?.sql,
  );
  f.setBeforeBatch(() => sqlite.exec('DROP TRIGGER review_points_no_delete'));
  await assert.rejects(award());
  assert.equal(await state(), 'partial');
  assert.equal(
    sqlite.prepare('SELECT COUNT(*) AS n FROM review_points_awards').get()?.n,
    0,
  );
  sqlite.exec(immutable);
  change(replaced);
  assert.equal(await state(), 'changed');
  assert.equal(await reviewOffer(db, 'customer', 'other'), null);
  await assert.rejects(award());
  change(guard);
  const receipt = await award();
  change(replaced);
  assert.deepEqual(await award(), receipt);
  assert.equal(
    sqlite.prepare('SELECT COUNT(*) AS n FROM review_points_awards').get()?.n,
    1,
  );
});

void test('fee matching checks the original receipt rules, unique indexes and exact trigger during activation', async (t) => {
  const f = await conversionFixture(true);
  t.after(f.dispose);
  const { sqlite } = f;
  const db = measure(t, f.db);
  const state = () => ledgerReadiness(db, 'fees');
  assert.equal(await state(), 'ready');
  for (const [operation, status] of [
    // Even before any new indexes, the widened receipt table is a change.
    [
      'DROP VIEW seller_conversion_ledger_v1; DROP TRIGGER conversion_credit_required; DROP INDEX conversion_charge_once; DROP INDEX conversion_credit_once',
      'partial',
    ],
    ['DROP VIEW seller_conversion_ledger_v1', 'partial'],
    ['DROP TRIGGER recovery_receipt_cap', 'partial'],
    [
      'DROP VIEW seller_conversion_ledger_v1; CREATE VIEW seller_conversion_ledger_v1 AS SELECT 0 AS ready',
      'changed',
    ],
    [
      "DROP INDEX conversion_credit_once; CREATE INDEX conversion_credit_once ON manual_receipt_uses(receipt_id) WHERE kind='seller_conversion'",
      'changed',
    ],
  ]) {
    sqlite.exec('BEGIN; ' + operation);
    assert.equal(await state(), status, operation);
    assert.equal(await conversionLedgerReady(db), false);
    sqlite.exec('ROLLBACK');
  }
  const credit = await conversionBank(f);
  await f.enable();
  await f.enable(true, 'conversionPayments');
  await saveConversionFees(db, 'reviewer', f.environment, {
    revision: null,
    currentStart: null,
    starts: null,
    fees: { self: 1000, assisted: 2500, waivedShops: [] },
    reason: 'Check the sample receipt.',
  });
  await f.act('submit');
  await f.act('approve', 'super_admin');
  await credit();
  const command = await f.prepare('apply', 'super_admin');
  const apply = () => changeConversion(db, f.ctx('super_admin'), command);
  const guard = String(
    sqlite
      .prepare(
        "SELECT sql FROM sqlite_master WHERE name='conversion_credit_required'",
      )
      .get()?.sql,
  );
  const replaced = guard.replace(
    "NEW.kind='seller_conversion'",
    "NEW.kind='SELLER_CONVERSION'",
  );
  assert.notEqual(guard, replaced);
  const change = (sql: string) =>
    sqlite.exec('DROP TRIGGER conversion_credit_required; ' + sql);
  f.setBeforeBatch(() => change(replaced));
  await assert.rejects(apply(), /changed/);
  assert.equal(await state(), 'changed');
  assert.equal((await f.read()).payment?.stage, 'blocked');
  await assert.rejects(apply());
  assert.equal(
    sqlite.prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses').get()?.n,
    0,
  );
  change(guard);
  await apply();
  change(replaced);
  await apply();
  assert.equal((await f.read()).payment?.stage, 'settled');
  assert.equal(
    sqlite.prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses').get()?.n,
    1,
  );
});
