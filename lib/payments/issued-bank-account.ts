// An existing order keeps the account it was issued. A different account
// selected for new orders cannot replace that instruction.
export function issuedBankAccountSql(orderId: 'w.order_id' | '?') {
  return `EXISTS(SELECT 1 FROM company_payment_instructions issued
    JOIN company_payment_account_versions issued_version ON issued_version.id=issued.account_version_id
    JOIN company_payment_accounts issued_account ON issued_account.id=issued_version.account_id
    WHERE issued.order_id=${orderId} AND issued_version.status='verified'
      AND HEX(issued_account.latest_version_id)=HEX(issued_version.id)
      ${orderId === '?' ? 'AND HEX(issued_version.id)=HEX(?)' : ''})`;
}

export const bankAccountReviewNotice =
  'We need to check the bank details for this order. Check with support before sending money.';

// Both the reminder worker and queued messages check the issued account
// and remaining balance. A submitted report stays with the review team.
export function pendingBankTransferSql(clock: string) {
  return `w.paid_at IS NULL AND w.closed_at IS NULL AND w.deadline_at>${clock}
    AND b.payable_paisa>b.received_paisa AND ${issuedBankAccountSql('w.order_id')}
    AND NOT EXISTS(SELECT 1 FROM manual_payment_claims c WHERE c.order_id=w.order_id
      AND c.current_state IN('submitted','clarified','needs_information'))
    AND NOT EXISTS(SELECT 1 FROM manual_payment_exceptions x WHERE x.order_id=w.order_id
      AND x.kind IN('receipt_reversal','cancelled_money','expired_money') AND x.state<>'resolved')`;
}

export async function pendingBankTransfer(db: D1Database, orderId: string, now: number) {
  return db.prepare(`SELECT w.issued_at AS issuedAt,w.deadline_at AS deadlineAt,w.cutoff_at AS cutoffAt
    FROM manual_payment_cutoffs w JOIN manual_payment_balances b ON b.order_id=w.order_id
    WHERE w.order_id=? AND ${pendingBankTransferSql('?')}`)
    .bind(orderId, now).first<{issuedAt: number; deadlineAt: number; cutoffAt: number}>();
}
