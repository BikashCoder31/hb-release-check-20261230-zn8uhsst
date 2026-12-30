import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conversionFixture,
  conversionBank,
  conversionListings,
} from './helpers/conversion-fixture';
import { conversionLedgerReady } from '../lib/managed-commerce/conversion-payment';
import { saveConversionFees } from '../lib/managed-commerce/upgrade-fees';
import {
  applyDueConversions,
  changeConversion,
} from '../lib/managed-commerce/conversion';
import { conversionQueue } from '../lib/managed-commerce/conversion-queue';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { recordReceiptReversal } from '../lib/payments/receipt-corrections';

async function approved(proposal = true, listings = 0) {
  const f = await conversionFixture(proposal);
  try {
    const credit = await conversionBank(f);
    if (listings) conversionListings(f, listings);
    await f.enable();
    await f.enable(true, 'conversionPayments');
    await saveConversionFees(f.db, 'reviewer', f.environment, {
      revision: null,
      currentStart: null,
      starts: null,
      fees: { self: 1000, assisted: 2500, waivedShops: [] },
      reason: 'Fictional payment test.',
    });
    await f.act('submit');
    assert.equal((await f.read()).payment?.account, undefined);
    await f.act('approve', 'super_admin');
    return { ...f, credit };
  } catch (error) {
    f.sqlite.close();
    throw error;
  }
}

void test('a paid plan rechecks the original credit and all 200 listings, then matches once at activation', async () => {
  const f = await approved(true, 200);
  try {
    const { db, sqlite, act, read, ctx, prepare, environment } = f;
    const run = (now = Date.now()) =>
      applyDueConversions(db, environment, now, Date.now() + 10000);
    const uses = () =>
      sqlite.prepare('SELECT * FROM manual_receipt_uses').all();
    const approval = await read();
    await assert.rejects(
      act('schedule', 'super_admin', { effective: Date.now() + 60000 }),
      /verifies one full credit/,
    );
    const credit = await f.credit();
    const stale = await prepare('apply', 'super_admin');
    await assert.rejects(
      act('schedule', 'super_admin', { effective: Date.now() - 1 }),
      /future Nepal time/,
    );
    sqlite.exec(
      "INSERT INTO user_roles(user_id,role,assigned_at) VALUES('helper','super_admin',1)",
    );
    const resume = async () => {
      await f.enable(true, 'conversionPayments');
      const key = 'conversionPayments';
      const request = (await controlPanel(db)).requests.find(
        (r) => r.change.key === key,
      );
      assert.ok(request);
      await saveControl(db, 'helper', {
        key,
        decision: 'approve',
        id: request.id,
        reason: 'Review the fictional fee control independently.',
      });
    };
    const other = { ...ctx('super_admin'), actorId: 'helper' };
    await assert.rejects(
      changeConversion(
        db,
        other,
        await prepare('schedule', 'super_admin', {
          effective: Date.now() + 60000,
        }),
      ),
      /approving Super Admin/,
    );
    const effective = Date.now() + 2500;
    const plan = await prepare('schedule', 'super_admin', { effective });
    const save = () => changeConversion(db, ctx('super_admin'), plan);
    f.setBeforeBatch(() => f.enable(false, 'conversionPayments'));
    await assert.rejects(save(), /changed/);
    assert.equal((await read()).status, 'fee_hold');
    await resume();
    // The old immediate form reaches the transaction after the plan is saved.
    f.setBeforeBatch(save);
    await assert.rejects(
      changeConversion(db, ctx('super_admin'), stale),
      /changed/,
    );
    await save();
    const scheduled = await read();
    assert.equal(scheduled.status, 'schedule');
    assert.equal(scheduled.effective, effective);
    assert.equal(scheduled.payment?.reference, approval.payment?.reference);
    assert.equal(scheduled.payment?.account, undefined);
    assert.deepEqual(scheduled.quote, approval.quote);
    assert.deepEqual(
      scheduled.history.map((h) => h.status),
      ['schedule', 'fee_hold', 'submit'],
    );
    assert.equal(
      (
        await conversionQueue(db, {
          ...ctx('super_admin'),
          role: 'super_admin',
          page: 1,
        })
      ).requests[0].step,
      'schedule',
    );
    await assert.rejects(
      changeConversion(db, ctx('super_admin'), stale),
      /changed/,
    );
    await assert.rejects(
      changeConversion(
        db,
        { ...ctx('super_admin'), now: effective - 1 },
        await prepare('apply', 'super_admin'),
      ),
      /scheduled time/,
    );
    assert.equal(await run(effective - 1), 0);
    assert.equal(uses().length, 0);
    await f.enable(false, 'conversionPayments');
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, effective - Date.now() + 5)),
    );
    assert.equal(await run(), 0);
    await resume();
    sqlite.exec("UPDATE users SET status='disabled' WHERE id='reviewer'");
    assert.equal(await run(), 0);
    sqlite.exec("UPDATE users SET status='active' WHERE id='reviewer'");
    await assert.rejects(
      changeConversion(
        db,
        { ...other, now: Date.now() },
        await prepare('apply', 'super_admin'),
      ),
      /original reviewer/,
    );
    f.setBeforeBatch(() =>
      sqlite.exec(
        "UPDATE products SET inventory_quantity=7 WHERE id='cup-200'",
      ),
    );
    assert.equal(await run(), 0);
    assert.equal(uses().length, 0);
    assert.equal((await read()).status, 'schedule');
    sqlite.exec("UPDATE products SET inventory_quantity=10 WHERE id='cup-200'");
    assert.equal(await run(), 1);
    assert.equal(await run(), 0);
    await save();
    assert.equal((await read()).payment?.stage, 'settled');
    assert.equal((await read()).effective, effective);
    assert.deepEqual(
      uses().map((row) => [row.target_id, row.receipt_id, row.amount_minor]),
      [[approval.revision, credit.id, 1000]],
    );
    assert.equal(
      sqlite
        .prepare(
          'SELECT COUNT(*) AS n FROM seller_agreement_acceptance_history',
        )
        .get()?.n,
      1,
    );
  } finally {
    f.sqlite.close();
  }
});

void test('a reversal blocks a paid schedule and cancellation retains the original Finance case', async () => {
  const f = await approved();
  try {
    const credit = await f.credit();
    const effective = Date.now() + 1200;
    const plan = await f.prepare('schedule', 'super_admin', { effective });
    await changeConversion(f.db, f.ctx('super_admin'), plan);
    const now = Date.now();
    await recordReceiptReversal(
      f.db,
      {
        actorId: 'reviewer',
        requestId: crypto.randomUUID(),
        expectedRevision: '0',
        now,
      },
      {
        receiptId: credit.id,
        amountMinor: 100,
        transactionIdentity: 'SCHEDULE-REVERSAL',
        bankAt: now,
        evidenceReference: 'Fictional reversed payment',
        reason: 'Bank returned part of the fictional payment.',
      },
    );
    const run = () =>
      applyDueConversions(f.db, f.environment, Date.now(), Date.now() + 10000);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, effective - Date.now() + 5)),
    );
    assert.equal(await run(), 0);
    assert.equal((await f.read()).payment?.stage, 'review');
    await assert.rejects(f.act('apply', 'super_admin'), /verify/);
    await f.enable(false);
    await f.act('cancel');
    await f.enable();
    assert.equal(await run(), 0);
    assert.equal((await f.read()).status, 'cancel');
    assert.equal(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses').get()
        ?.n,
      0,
    );
    assert.equal(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM company_receipt_reversals')
        .get()?.n,
      1,
    );
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT state FROM manual_payment_exceptions WHERE receipt_id=? AND kind='unallocated_credit'",
        )
        .get(credit.id)?.state,
      'open',
    );
  } finally {
    f.sqlite.close();
  }
});
void test('the original schema remains readable and cannot allocate upgrade fees', async () => {
  const f = await approved(false);
  try {
    assert.equal(await conversionLedgerReady(f.db), false);
    assert.match(
      (await f.read()).payment?.message ?? '',
      /ledger is unavailable/,
    );
    await assert.rejects(f.act('apply', 'super_admin'), /verify/);
    assert.equal((await f.read()).status, 'fee_hold');
  } finally {
    f.sqlite.close();
  }
});
void test('one independent, verified bank credit clears the frozen fee atomically with activation and stays visible after a bank reversal', async () => {
  const f = await approved();
  try {
    const { db, sqlite, read, prepare, act, ctx } = f;
    assert.equal(await conversionLedgerReady(db), true);
    const approvedView = await read();
    assert.equal(
      approvedView.payment?.account?.accountNumber,
      'SAMPLE-BANK-012',
    );
    assert.equal((await read('super_admin')).payment?.account, undefined);
    await assert.rejects(act('apply', 'super_admin'), /verify/);
    const receipt = await f.credit();
    assert.equal((await read('super_admin')).payment?.canApply, true);
    const command = await prepare('apply', 'super_admin');
    const run = () => changeConversion(db, ctx('super_admin'), command);
    f.setBeforeBatch(() => f.enable(false, 'conversionPayments'));
    await assert.rejects(run(), /changed/);
    assert.equal(
      sqlite.prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses').get()?.n,
      0,
    );
    await f.enable(true, 'conversionPayments');
    await run();
    await run();
    assert.equal((await read()).payment?.stage, 'settled');
    assert.equal((await read()).status, 'applied');
    const allocation = sqlite
      .prepare('SELECT * FROM manual_receipt_uses')
      .all();
    assert.equal(allocation.length, 1);
    assert.equal(allocation[0].target_id, approvedView.revision);
    assert.equal(allocation[0].kind, 'seller_conversion');
    assert.equal(allocation[0].amount_minor, 1000);
    assert.equal(allocation[0].receipt_id, receipt.id);
    assert.equal(
      sqlite
        .prepare(
          'SELECT state FROM manual_payment_exceptions WHERE receipt_id=?',
        )
        .get(receipt.id)?.state,
      'resolved',
    );
    for (const kind of ['order', 'cod', 'return', 'seller_conversion'])
      assert.throws(
        () =>
          sqlite
            .prepare(
              "INSERT INTO manual_receipt_uses(id,receipt_id,kind,target_id,amount_minor,state,created_by,created_at) VALUES('other',?,?,'other',1,'allocated','reviewer',1)",
            )
            .run(receipt.id, kind),
        /balance_exceeded|credit_required/,
      );
    await recordReceiptReversal(
      db,
      {
        actorId: 'reviewer',
        requestId: crypto.randomUUID(),
        expectedRevision: '1',
        now: Date.now(),
      },
      {
        receiptId: receipt.id,
        amountMinor: 100,
        transactionIdentity: 'FICTIONAL-REVERSAL',
        bankAt: Date.now() - 1,
        evidenceReference: 'Fictional reversal evidence',
        reason: 'Record a fictional payment correction.',
      },
    );
    assert.equal((await read()).payment?.stage, 'reversed');
    assert.equal((await read()).status, 'applied');
    assert.deepEqual(
      sqlite.prepare('SELECT * FROM manual_receipt_uses').all(),
      allocation,
    );
  } finally {
    f.sqlite.close();
  }
});
void test('ambiguous, premature, wrong amount, wrong payer or conflicted bank credits never activate a shop', async () => {
  for (const opt of [
    { amount: 999 },
    { bankAt: 1 },
    { payer: 'helper' },
    { conflicts: ['reviewer'] },
    { reference: 'OTHER-PURPOSE' },
    {},
  ]) {
    const f = await approved();
    try {
      await f.credit(opt);
      if (!Object.keys(opt).length) await f.credit();
      await assert.rejects(f.act('apply', 'super_admin'), /verify/);
      assert.equal((await f.read()).status, 'fee_hold');
      assert.equal(
        f.sqlite.prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses').get()
          ?.n,
        0,
      );
    } finally {
      f.sqlite.close();
    }
  }
});
void test('an incoming bank reversal during approval preserves the credit history and prevents the switch', async () => {
  const f = await approved();
  try {
    const credit = await f.credit();
    const attempt = await f.prepare('apply', 'super_admin');
    assert.equal((await f.read('super_admin')).payment?.canApply, true);
    f.setBeforeBatch(async () => {
      const now = Date.now();
      await recordReceiptReversal(
        f.db,
        {
          actorId: 'reviewer',
          requestId: crypto.randomUUID(),
          expectedRevision: '0',
          now,
        },
        {
          receiptId: credit.id,
          amountMinor: 100,
          transactionIdentity: 'FICTIONAL-PRE-ALLOCATION-REVERSAL',
          bankAt: now,
          evidenceReference: 'Fictional reversal evidence',
          reason: 'Return a fictional credit before use.',
        },
      );
    });
    await assert.rejects(
      changeConversion(f.db, f.ctx('super_admin'), attempt),
      /changed/,
    );
    assert.equal((await f.read()).payment?.stage, 'review');
    assert.equal((await f.read()).status, 'fee_hold');
    assert.equal(
      f.sqlite.prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses').get()
        ?.n,
      0,
    );
    assert.equal(
      f.sqlite
        .prepare('SELECT COUNT(*) AS n FROM company_receipt_reversals')
        .get()?.n,
      1,
    );
    assert.equal(
      f.sqlite
        .prepare(
          'SELECT COUNT(*) AS n FROM seller_agreement_acceptance_history',
        )
        .get()?.n,
      0,
    );
  } finally {
    f.sqlite.close();
  }
});
