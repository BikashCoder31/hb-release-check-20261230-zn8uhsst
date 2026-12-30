import { inspectLedger, ledgerReadiness } from '../operations/ledger-readiness';
import { readControl } from '../control-centre/access';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { getVerifiedCompanyReceivingAccount } from '../payments/company-accounts';
import { bankReceiptMayAllocateSql } from '../payments/manual-receipts';
import { offerGuard } from '../products/offer-support';
import { ManagedMakerAuthorizationError } from './maker-authority';

export async function conversionLedgerReady(db: D1Database): Promise<boolean> {
  return (await ledgerReadiness(db, 'fees')) === 'ready';
}
type Audience = 'super_admin' | 'owner' | 'admin';
type Bank = NonNullable<
  Awaited<ReturnType<typeof getVerifiedCompanyReceivingAccount>>
>;
type Payment = {
  stage: 'blocked' | 'waiting' | 'match' | 'review' | 'settled' | 'reversed';
  message: string;
  reference?: string;
  account?: Bank['account'];
  payer?: string;
  canApply?: boolean;
};
export type Allocation = { approvalId: string; useId: string };
type Hold = {
  approvalId: string;
  at: number;
  reviewer: string;
  helper: string | null;
  accountVersion: string | null;
  plannedCredit?: string;
};
type Context = {
  sellerId: string;
  owner: string;
  due: number;
  now: number;
  actorId: string;
  role: Audience;
  hold: Hold | null;
  settled?: Allocation | null;
};

// No transfer is sent here. Only the existing restricted company credit workflow
// can supply a verified receipt. One original approval consumes one whole credit
// in the same ledger that backs orders, cash, recoveries and returns.
export async function conversionPayment(db: D1Database, ctx: Context) {
  const { owner, role, actorId, sellerId, now, hold, due, settled } = ctx;
  function status(
    view: Payment,
    accountVersion: string | null = null,
    match: string | null = null,
    allocate?: () => Promise<{
      statements: D1PreparedStatement[];
      allocation: Allocation;
    }>,
    verify?: () => Promise<D1PreparedStatement[]>,
  ) {
    return { view, accountVersion, match, allocate, verify };
  }
  if (settled) {
    const backed = await db
      .prepare(`SELECT 1 FROM manual_receipt_uses u JOIN company_money_receipts r ON r.id=u.receipt_id
   WHERE u.id=? AND u.target_id=? AND u.state='allocated' AND u.kind='seller_conversion' AND u.amount_minor=? AND r.payer_user_id=?
   AND r.status='verified' AND NOT EXISTS(SELECT 1 FROM company_receipt_reversals x WHERE x.receipt_id=r.id)`)
      .bind(settled.useId, settled.approvalId, due, owner)
      .first();
    const reference = 'REG-' + settled.approvalId;
    return status(
      backed
        ? {
            stage: 'settled',
            reference,
            message: 'Finance matched the full fee to this approval.',
          }
        : {
            stage: 'reversed',
            reference,
            message:
              'Finance must review the bank record. The original fee and approved shop stay on file. Do not pay again.',
          },
    );
  }
  const control = await readControl(db, 'conversionPayments', sellerId, now);
  if (!control.enabled)
    return status({
      stage: 'blocked',
      message:
        'Super Admin paused fee payments. Do not send money. Any earlier credit stays with Finance.',
    });
  const ledger = await inspectLedger(db, 'fees');
  if (ledger.state !== 'ready')
    return status({
      stage: 'blocked',
      message:
        'The upgrade payment ledger is unavailable. Do not send money. Super Admin can waive the fee on a new request.',
    });
  const bank = await getVerifiedCompanyReceivingAccount(db, now);
  if (!bank)
    return status({
      stage: 'blocked',
      message:
        'Finance must publish a verified company bank account. Do not send money.',
    });
  if (!hold)
    return status(
      {
        stage: 'waiting',
        message:
          'Do not pay now. If approved, this page will show the company account and a unique reference.',
      },
      bank.accountVersionId,
    );
  if (!hold.accountVersion || hold.accountVersion !== bank.accountVersionId)
    return status({
      stage: 'blocked',
      message:
        'The receiving account changed or was unavailable at approval. Ask Finance to check any earlier credit before starting again. Do not send money.',
    });
  const reference = 'REG-' + hold.approvalId;
  const payer = role === 'super_admin' ? owner : undefined;
  const credits = await db
    .prepare(
      'SELECT id FROM company_money_receipts WHERE payer_reference=? LIMIT 2',
    )
    .bind(reference)
    .all<{ id: string }>();
  if (!credits.results.length && !hold.plannedCredit)
    return status(
      {
        stage: 'waiting',
        payer,
        reference,
        account: role === 'owner' ? bank.account : undefined,
        message:
          'Use this reference only for the exact fee from the verified owner. If you have already paid, wait for Finance. Never pay twice.',
      },
      bank.accountVersionId,
    );
  const review = () =>
    status({
      stage: 'review',
      reference,
      payer,
      message:
        'Finance must check this credit, the owner, amount, bank time, any other use or reversal. Do not pay again.',
    });
  if (credits.results.length !== 1) return review();
  const id = credits.results[0].id;
  const json =
    (db as D1Database & { dialect?: string }).dialect === 'mariadb'
      ? 'JSON_VALUE'
      : 'json_extract';
  // Only the current approving Super Admin may combine help, recording
  // the credit and applying it. The payer cannot verify their own payment.
  const match = `SELECT r.created_by AS recorder,c.revision,e.id AS exceptionId,e.revision AS exceptionRevision
 FROM company_money_receipts r JOIN company_receipt_controls c ON c.receipt_id=r.id
 CROSS JOIN (SELECT u.id,1 AS is_super_admin FROM users u JOIN user_roles approval ON approval.user_id=u.id
   WHERE HEX(u.id)=HEX(?) AND HEX(u.status)=HEX('active') AND HEX(approval.role)=HEX('super_admin')) finance_staff
 JOIN company_payment_account_current current_bank ON current_bank.currency='NPR' AND current_bank.version_id=r.account_version_id
 JOIN company_payment_account_versions v ON v.id=r.account_version_id AND v.status='verified'
 JOIN company_payment_accounts a ON a.latest_version_id=v.id AND a.id=v.account_id
 JOIN manual_payment_exceptions e ON e.receipt_id=r.id AND e.source_key=? AND e.kind='unallocated_credit' AND e.state='open'
 WHERE r.id=? AND ${bankReceiptMayAllocateSql(db)} AND r.status='verified' AND r.currency='NPR' AND r.amount_minor=? AND r.account_version_id=?
 AND HEX(r.payer_reference)=HEX(?) AND HEX(r.payer_user_id)=HEX(?) AND r.bank_at>=? AND r.confirmed_at>=r.bank_at
 AND r.confirmed_at<=? AND v.verified_at<=r.bank_at AND current_bank.updated_at<=r.bank_at
 AND r.created_by<>r.payer_user_id AND (r.created_by<>? OR HEX(r.created_by)=HEX(finance_staff.id))
 AND length(trim(r.evidence_reference))>=8
 AND EXISTS(SELECT 1 FROM audit_logs evidence WHERE evidence.action='manual.payment.receipt.recorded' AND evidence.subject_type='manual_payment'
  AND evidence.subject_id=r.account_version_id AND evidence.actor_id=r.created_by AND HEX(${json}(evidence.command_result_json,'$.id'))=HEX(r.id))
 AND NOT EXISTS(SELECT 1 FROM company_receipt_conflicts x WHERE x.receipt_id=r.id AND x.user_id=r.created_by AND HEX(r.created_by)<>HEX(finance_staff.id))
 AND NOT EXISTS(SELECT 1 FROM company_money_receipts other WHERE other.payer_reference=r.payer_reference AND other.id<>r.id)
 AND NOT EXISTS(SELECT 1 FROM manual_payment_exceptions x WHERE x.receipt_id=r.id AND x.id<>e.id)
 AND NOT EXISTS(SELECT 1 FROM company_receipt_reversals z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM manual_receipt_uses u WHERE u.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM seller_recovery_allocations z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM seller_recovery_repayment_claims z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM seller_recovery_repayment_attributions z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM customer_refund_reversals z WHERE z.receipt_id=r.id)
 AND NOT EXISTS(SELECT 1 FROM refund_obligations z WHERE z.receipt_id=r.id)`;
  const values = [
    hold.reviewer,
    'receipt:' + id,
    id,
    due,
    bank.accountVersionId,
    reference,
    owner,
    hold.at,
    now,
    hold.helper ?? '',
  ];
  const verified = await db
    .prepare(match)
    .bind(...values)
    .first<{
      recorder: string;
      revision: number;
      exceptionId: string;
      exceptionRevision: number;
    }>();
  if (!verified) return review();
  // A plan covers only the reviewed credit and its open Finance case.
  // A changed or missing credit must never lead to new payment instructions.
  const matchKey = JSON.stringify([
    id,
    verified.revision,
    verified.exceptionId,
    verified.exceptionRevision,
    verified.recorder,
  ]);
  if (hold.plannedCredit && hold.plannedCredit !== matchKey) return review();
  const canApply = role === 'super_admin' && actorId === hold.reviewer;
  const verify = async () => {
    const auth = await staffMutationGuard(
      db,
      actorId,
      'payment.receipt.verify',
      ManagedMakerAuthorizationError,
      'super_admin',
    );
    return [
      // The receipt control is the native serialization point shared
      // with order allocation, reversals, returns and recoveries.
      ...(json === 'JSON_VALUE'
        ? [
            db
              .prepare(
                'SELECT receipt_id FROM company_receipt_controls WHERE receipt_id=? FOR UPDATE',
              )
              .bind(id),
            db.prepare(
              "SELECT version_id FROM company_payment_account_current WHERE currency='NPR' FOR UPDATE",
            ),
          ]
        : []),
      ...auth.statements,
      ...control.guards(),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM (${match}) checked WHERE checked.recorder=? AND checked.revision=? AND checked.exceptionId=? AND checked.exceptionRevision=?) AND ${ledger.condition}`,
        [
          ...values,
          verified.recorder,
          verified.revision,
          verified.exceptionId,
          verified.exceptionRevision,
          ...ledger.params,
        ],
      ),
    ];
  };
  const allocate = canApply
    ? async () => {
        const useId = crypto.randomUUID(),
          clock = checkoutCommitClock(db);
        return {
          allocation: { approvalId: hold.approvalId, useId },
          statements: [
            ...(await verify()),
            db
              .prepare(
                'UPDATE company_receipt_controls SET revision=revision+1 WHERE receipt_id=? AND revision=?',
              )
              .bind(id, verified.revision),
            db
              .prepare(`INSERT INTO manual_receipt_uses(id,receipt_id,kind,target_id,amount_minor,state,created_by,created_at)
      VALUES(?,?,'seller_conversion',?,?,'allocated',?,${clock})`)
              .bind(useId, id, hold.approvalId, due, actorId),
            db
              .prepare(
                `UPDATE manual_payment_exceptions SET state='resolved',last_event_id=?,revision=revision+1,updated_at=${clock} WHERE id=? AND revision=? AND state='open'`,
              )
              .bind(useId, verified.exceptionId, verified.exceptionRevision),
            ...offerGuard(
              db,
              `EXISTS(SELECT 1 FROM manual_receipt_uses u JOIN manual_payment_exceptions e ON e.last_event_id=u.id AND e.receipt_id=u.receipt_id
      JOIN company_receipt_controls c ON c.receipt_id=u.receipt_id JOIN manual_receipt_bank_backing b ON b.receipt_use_id=u.id
      WHERE u.id=? AND e.state='resolved' AND c.revision=? AND b.amount_paisa=? AND u.kind='seller_conversion')`,
              [useId, verified.revision + 1, due],
            ),
          ],
        };
      }
    : undefined;
  return status(
    {
      stage: 'match',
      reference,
      payer,
      canApply,
      message: hold.plannedCredit
        ? 'Finance found the same credit. We will check it again at the planned time before switching the shop. Do not pay again.'
        : 'Finance found one verified bank credit. The approving Super Admin can switch the shop now or choose a later time. Do not send money again.',
    },
    bank.accountVersionId,
    matchKey,
    allocate,
    canApply ? verify : undefined,
  );
}
