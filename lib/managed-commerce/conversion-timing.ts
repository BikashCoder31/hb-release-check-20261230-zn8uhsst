// A fee credit belongs to the original approval. Keep it as the most recent
// shop decision until the ledger matches the credit and switches the shop.
// A cancellation supersedes that approval and its time in one step.
export const timingSource = 'seller_conversion_timing';
export const timingJoin = `LEFT JOIN audit_logs timing
 ON a.action='seller.conversion.fee_hold' AND timing.subject_type='${timingSource}' AND timing.subject_id=a.id`;

export type TimingRow = {
  planId: string | null;
  plannedBy: string | null;
  plannedAt: number | null;
  plan: string | null;
};

export function paidTiming(row: TimingRow, reviewer: string | null) {
  if (!row.planId) return null;
  const data = JSON.parse(row.plan ?? 'null') as {
    effective: number;
    credit: string;
  } | null;
  if (
    !reviewer ||
    row.plannedBy !== reviewer ||
    !row.plannedAt ||
    !data ||
    !Number.isSafeInteger(data.effective) ||
    data.effective <= row.plannedAt ||
    typeof data.credit !== 'string' ||
    !data.credit
  )
    throw new Error('Staff must check the saved registration time.');
  return {
    id: row.planId,
    at: row.plannedAt,
    effective: data.effective,
    credit: data.credit,
  };
}
