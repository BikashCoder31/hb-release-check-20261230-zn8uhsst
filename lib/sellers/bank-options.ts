import { readControl } from '../control-centre/access';
import type { BankReminderTime } from '../control-centre/features';
import { offerGuard } from '../products/offer-support';

// The general withdrawal endpoint must not leave a first bank file pending.
// Callers use alias c for the protected change case.
const firstBankCaseSql = `c.kind='bank' AND c.original_bank_reference IS NULL
  AND c.source_document_id IS NULL AND c.source_request_id IS NULL
  AND c.active_permission_id IS NULL AND c.invalid_current=0`;
export const firstBankReviewSql = `${firstBankCaseSql} AND c.status IN ('open','rejected')
  AND c.proposed_json IS NOT NULL AND c.replacement_document_id IS NOT NULL`;
const withdrawnFirstBankSql = `${firstBankCaseSql} AND c.status='withdrawn'
  AND c.proposed_json IS NULL AND c.replacement_document_id IS NULL`;
export const unfinishedFirstBankSql = `((${firstBankReviewSql}) OR (${withdrawnFirstBankSql}))`;

// A managed shop keeps its application status while it trades. Its participation
// stage is the approval record. A registered shop uses seller_profiles.status.
// An owner who withdrew their first file can finish that same review even
// if new early applications have since been paused.
const approvedOrResuming = `EXISTS(SELECT 1 FROM seller_profiles s WHERE s.id=? AND
  (s.status='approved' OR (s.status='under_review' AND EXISTS(
    SELECT 1 FROM seller_participation_profiles p WHERE p.seller_id=s.id
      AND p.participation_route='managed_maker' AND p.application_stage IN ('approved_for_activation','active')))
    OR (s.payout_account_reference IS NULL AND EXISTS(
      SELECT 1 FROM seller_protected_change_cases c JOIN seller_capability_holds h
        ON h.case_id=c.id AND h.seller_id=c.seller_id AND h.capability='payouts' AND h.released_at IS NULL
      WHERE c.seller_id=s.id AND ${withdrawnFirstBankSql}))))`;

export async function firstBankAccess(db:D1Database, sellerId:string, now:number) {
  if (await db.prepare('SELECT 1 WHERE '+approvedOrResuming).bind(sellerId).first())
    return { enabled:true, guards:()=>offerGuard(db,approvedOrResuming,[sellerId]) };
  const control=await readControl(db,'earlyBankDetails',sellerId,now);
  return { enabled:control.enabled, guards:control.guards };
}

export const waitForApproval='You can add your account in Earnings once your shop is approved. We’ll check it before your first payout.';

// This only selects in-app copy. It cannot make any money payable.
export type BankMilestone=BankReminderTime;
export function bankReminderAt(start:BankMilestone, reached:BankMilestone) {
  return reached==='earnings'||start==='registration'||start===reached ? reached : null;
}
export async function readBankReminder(db:D1Database,sellerId:string,now:number,reached:BankMilestone) {
  const control=await readControl(db,'bankReminders',sellerId,now);
  return control.enabled ? bankReminderAt(control.setting.rule.bankReminderTime??'registration',reached) : null;
}
