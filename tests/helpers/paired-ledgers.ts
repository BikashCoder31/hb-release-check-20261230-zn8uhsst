// MariaDB DDL commits implicitly. Exercise its inverse only in a private,
// single-writer fixture, before either ledger accepts its first entry.
import assert from 'node:assert/strict';
import { ledgerReadiness } from '../../lib/operations/ledger-readiness';
import { digest, readSource, type NativeLedgerFixture } from './ledger-mariadb';
import { feeProposal } from './conversion-mariadb';

type Entry = { path: string; usage: string; sha256: string };

export async function loadNativeBaseline({ sql }: NativeLedgerFixture) {
  const manifest = JSON.parse(
    await readSource('deployment/babal/release-manifest.json'),
  ) as { migrations: Entry[] };
  const [base, ...additive] = manifest.migrations;
  assert.equal(base.path, 'deployment/babal/mariadb-schema.sql');
  // This is the historical source fixture, not an assembled release package.
  const historical = await readSource(base.path);
  assert.equal(
    digest(historical),
    '70f52749d19f5ec87375f897c8d50c8c040e09bfa20a6f36184c3399e49791e8',
  );
  const companions = await Promise.all(
    additive.map(async (entry) => {
      assert.equal(entry.usage, 'additive-maintenance');
      assert.match(
        entry.path,
        /^deployment\/babal\/(?:migrations\/)?[a-z0-9-]+\.sql$/,
      );
      const text = await readSource(entry.path);
      assert.equal(digest(text), entry.sha256, entry.path);
      return text;
    }),
  );
  // Exercise the exact case-sensitive historical receipt constraints as well
  // as the earlier base-schema variant covered by conversion-mariadb.ts.
  const parity = await readSource('deployment/babal/mariadb-check-parity.sql');
  const checks = parity
    .split('\n')
    .filter((line) =>
      line
        .trimStart()
        .startsWith('ALTER TABLE `manual_receipt_uses` ADD CONSTRAINT'),
    );
  assert.equal(checks.length, 2);
  sql([historical, ...companions, ...checks].join('\nDELIMITER ;\n'));
  assert.equal(
    sql('SELECT @@foreign_key_checks,@@check_constraint_checks;'),
    '1\t1',
  );
  return additive.length;
}

export async function rehearseNativePair({
  sql,
  db,
  dataDigest,
}: NativeLedgerFixture) {
  const fees = await feeProposal();
  const reviews = await readSource('lib/incentives/review-rewards-mariadb.sql');
  const state = async () => [
    await ledgerReadiness(db, 'fees'),
    await ledgerReadiness(db, 'reviews'),
  ];
  assert.deepEqual(await state(), ['absent', 'absent']);
  const before = dataDigest();
  const metadata = () =>
    digest(
      sql(`SELECT TABLE_NAME,TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME;
    SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,EVENT_MANIPULATION,ACTION_TIMING,ACTION_ORDER,HEX(ACTION_STATEMENT),SQL_MODE
    FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() ORDER BY TRIGGER_NAME;
    SELECT TABLE_NAME,CONSTRAINT_NAME,LEVEL,CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS
    WHERE CONSTRAINT_SCHEMA=DATABASE() ORDER BY TABLE_NAME,CONSTRAINT_NAME;
    SELECT TABLE_NAME,COLUMN_NAME,COLUMN_TYPE,COLUMN_DEFAULT,IS_NULLABLE,COLLATION_NAME
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='manual_receipt_uses' ORDER BY ORDINAL_POSITION;
    SELECT TABLE_NAME,CONSTRAINT_NAME,COLUMN_NAME,REFERENCED_TABLE_NAME,REFERENCED_COLUMN_NAME
    FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA=DATABASE() ORDER BY TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION;`),
    );
  const original = metadata();
  const guards =
    sql(`SELECT HEX(CONCAT('CREATE TRIGGER ',TRIGGER_NAME,' ',ACTION_TIMING,' ',EVENT_MANIPULATION,' ON ',EVENT_OBJECT_TABLE,' FOR EACH ROW ',ACTION_STATEMENT))
    FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE()
    AND TRIGGER_NAME IN ('loyalty_accounts_guard','loyalty_config_guard','loyalty_day_insert_guard','loyalty_day_update_guard')`)
      .split('\n')
      .map((hex) => Buffer.from(hex, 'hex').toString());
  assert.equal(guards.length, 4);
  const kind =
    sql(`SELECT CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE()
    AND TABLE_NAME='manual_receipt_uses' AND CONSTRAINT_NAME='hb_ck_manual_receipt_uses_6e9adcb579'`);
  assert.ok(kind);
  function reverse() {
    assert.equal(
      sql(`SELECT (SELECT COUNT(*) FROM review_points_awards)
       +(SELECT COUNT(*) FROM manual_receipt_uses WHERE kind='seller_conversion')
       +(SELECT COUNT(*) FROM seller_conversion_fee_allocations);`),
      '0',
      'Keep both ledgers after any posting.',
    );
    assert.equal(dataDigest(), before, 'Stop on any change to existing work.');
    sql(`DROP VIEW seller_conversion_ledger_v1;
      DROP TRIGGER conversion_credit_required;
      DROP TRIGGER conversion_credit_used;
      DROP TABLE seller_conversion_fee_allocations;
      ALTER TABLE manual_receipt_uses DROP CONSTRAINT conversion_receipt_kind_exact,
        MODIFY COLUMN kind VARCHAR(191) NOT NULL CHECK(kind IN('order','cod','return')),
        ADD CONSTRAINT hb_ck_manual_receipt_uses_6e9adcb579 CHECK (${kind});
      DROP TRIGGER loyalty_accounts_guard;
      DROP TRIGGER loyalty_config_guard;
      DROP TRIGGER loyalty_day_insert_guard;
      DROP TRIGGER loyalty_day_update_guard;
      DROP TABLE review_points_awards;
      DELIMITER $$
${guards.join('$$\n')}$$
DELIMITER ;`);
  }
  sql(fees);
  assert.deepEqual(await state(), ['ready', 'absent']);
  sql(reviews);
  assert.deepEqual(await state(), ['ready', 'ready']);
  assert.equal(dataDigest(), before);
  sql('DROP TRIGGER review_points_post;');
  assert.deepEqual(await state(), ['ready', 'partial']);
  sql(
    'CREATE TRIGGER review_points_post AFTER INSERT ON review_points_awards FOR EACH ROW SET @ignored=1;',
  );
  assert.deepEqual(await state(), ['ready', 'changed']);
  sql('DROP TRIGGER conversion_credit_required;');
  assert.deepEqual(await state(), ['partial', 'changed']);
  sql(
    'CREATE TRIGGER conversion_credit_required BEFORE INSERT ON manual_receipt_uses FOR EACH ROW SET @ignored=1;',
  );
  assert.deepEqual(await state(), ['changed', 'changed']);
  reverse();
  assert.equal(
    metadata(),
    original,
    'Rollback must restore the original constraints, keys and trigger bodies and order.',
  );
  assert.equal(dataDigest(), before);
  assert.deepEqual(await state(), ['absent', 'absent']);
  // Verify a clean reinstall in the other order. The two features must
  // remain independent when one is absent or incomplete.
  sql(reviews);
  assert.deepEqual(await state(), ['absent', 'ready']);
  sql(fees);
  assert.deepEqual(await state(), ['ready', 'ready']);
  assert.equal(dataDigest(), before);
  return reverse;
}
