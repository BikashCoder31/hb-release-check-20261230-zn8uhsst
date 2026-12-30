import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { format } from 'mysql2';
import { conversionFixture, conversionBank } from './conversion-fixture';
import { conversionPayment } from '../../lib/managed-commerce/conversion-payment';
import { saveConversionFees } from '../../lib/managed-commerce/upgrade-fees';
import {
  readSource,
  withLedgerMaria,
  type NativeLedgerFixture,
} from './ledger-mariadb';

export const feeProposal = () =>
  readSource('lib/managed-commerce/conversion-receipts.mariadb.proposal.sql');

// Build approval and receipt evidence through the existing in-memory workflow.
// Import only these synthetic records before changing the native schema.
export async function prepareNativeFee({
  sql,
  db,
  dataDigest,
}: NativeLedgerFixture) {
  const f = await conversionFixture(true);
  try {
    const { sqlite } = f;
    assert.ok(
      sqlite
        .prepare('PRAGMA database_list')
        .all()
        .every((row) => row.file === ''),
    );
    const credit = await conversionBank(f, ['reviewer']);
    await f.enable();
    await f.enable(true, 'conversionPayments');
    await saveConversionFees(f.db, 'reviewer', f.environment, {
      revision: null,
      currentStart: null,
      starts: null,
      fees: { self: 1000, assisted: 2500, waivedShops: [] },
      reason: 'Fictional receipt ledger test.',
    });
    await f.act('submit');
    await f.act('approve', 'super_admin');
    const request = await f.read();
    const bank = await credit({ actor: 'reviewer' });
    const prior = await credit({ amount: 1234, reference: 'PREVIOUS-RETURN' });
    const approvalId = request.revision;
    assert.ok(approvalId);
    function copyTable(table: string, filter = '') {
      const names = sql(
        format(
          "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND IS_GENERATED='NEVER';",
          [table],
        ),
      ).split('\n');
      const rows = sqlite
        .prepare('SELECT * FROM ' + table + ' ' + filter)
        .all();
      assert.ok(rows.length, table);
      const fields = Object.keys(rows[0]).filter((c) => names.includes(c));
      sql(
        format('INSERT INTO ?? (??) VALUES ?;', [
          table,
          fields,
          rows.map((row) => fields.map((c) => row[c])),
        ]),
      );
    }
    for (const table of [
      'users',
      'user_roles',
      'seller_profiles',
      'company_payment_accounts',
      'company_payment_account_identities',
      'company_payment_account_versions',
    ])
      copyTable(table);
    copyTable('marketplace_settings', "WHERE `key` LIKE 'control:%'");
    const current = sqlite
      .prepare(
        "SELECT version_id,updated_at FROM company_payment_account_current WHERE currency='NPR'",
      )
      .get()!;
    sql(
      format(
        "UPDATE company_payment_account_current SET revision=revision+1,updated_by='reviewer',version_id=?,updated_at=? WHERE currency='NPR';",
        [current.version_id, current.updated_at],
      ),
    );
    for (const table of [
      'company_money_receipts',
      'company_receipt_controls',
      'company_receipt_conflicts',
      'manual_payment_exceptions',
    ])
      copyTable(table);
    copyTable(
      'audit_logs',
      "WHERE subject_type IN ('seller_conversion','manual_payment')",
    );
    sql(
      format(
        "INSERT INTO manual_receipt_uses(id,receipt_id,kind,target_id,amount_minor,state,created_by,created_at) VALUES('retained-use',?,'return','prior-return',1234,'reserved','reviewer',?);",
        [prior.id, Date.now()],
      ),
    );
    const hold = sqlite
      .prepare('SELECT created_at FROM audit_logs WHERE id=?')
      .get(approvalId)!;
    const match = () =>
      conversionPayment(db, {
        now: Date.now(),
        role: 'super_admin',
        actorId: 'reviewer',
        owner: f.actorId,
        sellerId: f.sellerId,
        due: 1000,
        hold: {
          approvalId,
          at: Number(hold.created_at),
          accountVersion: String(current.version_id),
          reviewer: 'reviewer',
          helper: null,
        },
      });
    const use = (
      kind: string,
      amount = 1000,
      target = approvalId,
      actor = 'reviewer',
    ) =>
      sql(
        format(
          "INSERT INTO manual_receipt_uses(id,receipt_id,kind,target_id,amount_minor,state,created_by,created_at) VALUES('attempt',?,?,?,?,'allocated',?,?);",
          [bank.id, kind, target, amount, actor, Date.now()],
        ),
      );
    const checkPrior = () =>
      assert.equal(
        sql(
          "SELECT amount_paisa FROM manual_receipt_bank_backing WHERE receipt_use_id='retained-use';",
        ),
        '1234',
      );
    checkPrior();
    const checkBlocked = async () => {
      const state = await match();
      assert.equal(state.view.stage, 'blocked');
      assert.equal(state.view.account, undefined);
      assert.equal(state.allocate, undefined);
    };
    const post = async () => {
      assert.throws(
        () => use('seller_conversion', 999),
        /conversion_verified_credit_required/,
      );
      assert.throws(
        () => use('seller_conversion', 1000, 'other'),
        /conversion_verified_credit_required/,
      );
      assert.throws(
        () => use('seller_conversion', 1000, approvalId, 'finance'),
        /conversion_verified_credit_required/,
      );
      assert.throws(
        () => use('SELLER_CONVERSION'),
        /conversion_receipt_kind_exact/,
      );
      const payment = await match();
      assert.equal(payment.view.stage, 'match', payment.view.message);
      assert.ok(payment.allocate);
      const { statements, allocation } = await payment.allocate();
      const original = dataDigest();
      // Change only metadata after preparing the matching request. An
      // otherwise valid credit must be stopped by the transaction guard.
      sql('CREATE INDEX fixture_fee_drift ON manual_receipt_uses(created_at);');
      await assert.rejects(
        db.batch(statements),
        /ERROR 4025 .*operation_transaction_guards/,
      );
      assert.equal(dataDigest(), original);
      sql('DROP INDEX fixture_fee_drift ON manual_receipt_uses;');
      // Fail after exception closure. None of the credit, approval link,
      // receipt revision or exception state may survive this aborted batch.
      await assert.rejects(
        db.batch([
          ...statements,
          db.prepare("SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fee_rollback'"),
        ]),
        /ERROR 1644 .*fee_rollback/,
      );
      assert.equal(dataDigest(), original);
      await db.batch(statements);
      assert.equal(
        sql(
          format(
            `SELECT e.state,b.amount_paisa FROM manual_payment_exceptions e
      JOIN seller_conversion_fee_allocations f ON f.receipt_id=e.receipt_id AND f.use_id=e.last_event_id
      JOIN manual_receipt_bank_backing b ON b.receipt_use_id=f.use_id WHERE f.approval_id=? AND f.use_id=? AND f.receipt_id=?;`,
            [approvalId, allocation.useId, bank.id],
          ),
        ),
        'resolved\t1000',
      );
      const posted = dataDigest();
      await assert.rejects(
        db.batch(statements),
        /CONSTRAINT|guard|balance_exceeded|credit_required|Duplicate entry/,
      );
      assert.equal((await match()).allocate, undefined);
      for (const kind of ['order', 'cod', 'return', 'seller_conversion'])
        assert.throws(() => use(kind, 1), /balance_exceeded|credit_required/);
      assert.throws(
        () =>
          sql(
            'UPDATE seller_conversion_fee_allocations SET approval_id=approval_id;',
          ),
        /conversion_credit_immutable/,
      );
      assert.throws(
        () => sql('DELETE FROM seller_conversion_fee_allocations;'),
        /conversion_credit_retained/,
      );
      assert.throws(
        () =>
          sql(
            "UPDATE manual_receipt_uses SET amount_minor=1 WHERE kind='seller_conversion';",
          ),
        /manual_receipt_use_immutable/,
      );
      assert.equal(
        sql('SELECT COUNT(*) FROM seller_conversion_fee_allocations;'),
        '1',
      );
      assert.equal(
        sql(
          "SELECT COUNT(*) FROM manual_receipt_uses WHERE kind='seller_conversion';",
        ),
        '1',
      );
      checkPrior();
      assert.equal(dataDigest(), posted);
    };
    return { checkBlocked, post, checkPrior };
  } finally {
    f.dispose();
  }
}

// Keep the original standalone base-schema check as well as the paired one.
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  void withLedgerMaria(async (native) => {
    native.sql(await readSource('deployment/babal/mariadb-schema.sql'));
    native.sql(
      await readSource('deployment/babal/mariadb-marketplace-settings.sql'),
    );
    const fee = await prepareNativeFee(native);
    await fee.checkBlocked();
    native.sql(await feeProposal());
    await fee.post();
    console.log(
      'Isolated MariaDB receipt matching, rollback, retention and duplicate checks passed.',
    );
  }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
