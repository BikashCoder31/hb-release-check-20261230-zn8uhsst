import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { actionableOrderFixture } from './helpers/order-response-fixture';
import { previousDailyClaim } from './helpers/ledger-daily';
import { ledgerReadiness } from '../lib/operations/ledger-readiness';
import { snapshotRecords } from '../scripts/staging/rehearse-local-0183.mjs';
import { inspectCurrentRuntimeSchema } from '../lib/operations/runtime-schema-readiness.mjs';
import { reviewPostingReady } from '../lib/incentives/review-reward-funding';
import { conversionLedgerReady } from '../lib/managed-commerce/conversion-payment';

void test('both optional ledgers preserve an earlier paid order, every row id and receipt guard, and reject partial installations', async (t) => {
  // The rehearsal accepts no path or connection from its caller. All records
  // come from the synthetic order fixture, including an allocated bank credit.
  let replay!: Awaited<ReturnType<typeof previousDailyClaim>>;
  const { db, sqlite, dispose } = await actionableOrderFixture({
    async beforeRelease(fixture) {
      replay = await previousDailyClaim(fixture.db);
    },
  });
  t.after(dispose);
  assert.ok(
    sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  const inspect = () => inspectCurrentRuntimeSchema(sqlite, {});
  const ready = () => {
    const { missing, changed } = inspect();
    assert.deepEqual({ missing, changed }, { missing: [], changed: [] });
  };
  const records = (): { name: string; count: number; digest: string }[] =>
    snapshotRecords(sqlite).filter(
      (r: { name: string }) => r.name !== 'review_points_awards',
    );
  const original = records();
  const state = async () => [
    await ledgerReadiness(db, 'fees'),
    await ledgerReadiness(db, 'reviews'),
  ];
  assert.deepEqual(await state(), ['absent', 'absent']);
  assert.ok(
    sqlite
      .prepare(
        "SELECT 1 FROM manual_receipt_uses WHERE kind='order' AND state='allocated'",
      )
      .get(),
  );
  ready();
  assert.equal(await conversionLedgerReady(db), false);
  assert.equal(await reviewPostingReady(db), false);
  const [definition, guards] = readFileSync(
    new URL(
      '../lib/managed-commerce/conversion-receipts.proposal.sql',
      import.meta.url,
    ),
    'utf8',
  ).split('-- Install these statements after the original receipt guards.');
  const points = readFileSync(
    new URL('../lib/incentives/review-rewards-sqlite.sql', import.meta.url),
    'utf8',
  );
  const objects = () =>
    sqlite
      .prepare(
        "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name='manual_receipt_uses' AND type IN('trigger','index') AND sql IS NOT NULL ORDER BY rowid",
      )
      .all();
  const prior = objects();
  assert.ok(prior.some((row) => row.type === 'trigger'));
  // SQLite needs a rebuilt CHECK constraint. Retain original implicit ids,
  // indexes and triggers. Rehearse a complete rollback before trying again.
  sqlite.exec('PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON;');
  for (const commit of [false, true]) {
    sqlite.exec(
      'BEGIN; ALTER TABLE manual_receipt_uses RENAME TO previous_uses;',
    );
    sqlite.exec(definition);
    sqlite.exec(
      'INSERT INTO manual_receipt_uses(rowid,id,receipt_id,kind,target_id,amount_minor,state,created_by,created_at,revision) SELECT rowid,* FROM previous_uses; DROP TABLE previous_uses;',
    );
    for (const row of prior) sqlite.exec(String(row.sql));
    assert.equal(inspect().ready, false);
    sqlite.exec(guards);
    ready();
    sqlite.exec(points);
    ready();
    assert.equal(
      sqlite.prepare('SELECT COUNT(*) n FROM review_points_awards').get()?.n,
      0,
    );
    assert.deepEqual(sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    assert.deepEqual(records(), original);
    sqlite.exec(commit ? 'COMMIT' : 'ROLLBACK');
    assert.equal(await reviewPostingReady(db), commit);
    assert.equal(await conversionLedgerReady(db), commit);
    assert.deepEqual(
      await state(),
      commit ? ['ready', 'ready'] : ['absent', 'absent'],
    );
    assert.deepEqual(records(), original);
    ready();
  }
  sqlite.exec('PRAGMA legacy_alter_table=OFF; PRAGMA foreign_keys=ON;');
  assert.equal(sqlite.prepare('PRAGMA foreign_keys').get()?.foreign_keys, 1);
  await replay();
  assert.throws(
    () =>
      sqlite.exec(
        "UPDATE manual_receipt_uses SET amount_minor=1 WHERE kind='order'",
      ),
    /manual_receipt_use_immutable/,
  );
  assert.throws(
    () =>
      sqlite.exec(
        "INSERT INTO manual_receipt_uses SELECT 'duplicate',receipt_id,'seller_conversion',target_id,amount_minor,state,created_by,created_at,revision FROM manual_receipt_uses WHERE kind='order'",
      ),
    /conversion_verified_credit_required|balance_exceeded/,
  );
  assert.throws(
    () => sqlite.exec('UPDATE loyalty_accounts SET balance_points=0'),
    /loyalty_account_changed/,
  );
  assert.deepEqual(
    objects().filter((row) => prior.some((old) => old.name === row.name)),
    prior,
  );
  assert.equal(
    sqlite.prepare('PRAGMA integrity_check').get()?.integrity_check,
    'ok',
  );
  for (const name of [
    'conversion_credit_required',
    'review_points_post',
    'loyalty_accounts_guard',
  ]) {
    sqlite.exec('BEGIN; DROP TRIGGER ' + name);
    assert.deepEqual(inspect().missing, ['trigger:' + name]);
    if (name === 'conversion_credit_required')
      assert.equal(await conversionLedgerReady(db), false);
    else assert.equal(await reviewPostingReady(db), false);
    sqlite.exec('ROLLBACK');
  }
  assert.deepEqual(records(), original);
  t.diagnostic(
    'Verified ' +
      original.length +
      ' SQLite tables, ' +
      original.reduce((n, row) => n + row.count, 0) +
      ' retained synthetic rows including row IDs, an earlier paid order and daily claim.',
  );
  ready();
});
