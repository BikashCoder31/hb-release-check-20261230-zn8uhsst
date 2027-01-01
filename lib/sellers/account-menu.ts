import { readStaffShortcut, type StaffShortcut } from '../auth/staff-workspace-link';
import { readControl } from '../control-centre/access';
import type { SellerCenterAccess } from '../db/repositories/seller-center-access';
import { getPublicMakerProfile } from '../db/repositories/customers';
import { hasOrderableProduct } from './onboarding-checklist';
import { readSellerPayoutFixes } from './payout-fixes';
import { needsDocumentCorrection, readChecklistDocuments } from './shop-checklist-evidence';
import { getStudioReadiness } from './studio-readiness';
import type { SellerMenuChoice } from './account-shortcuts';

type Viewer = Pick<SellerCenterAccess, 'userId'|'authSubject'|'sellerId'|'status'|'approvedSeller'>;
export type SellerMenu = {
  status: 'Shop open' | 'No items available' | 'Not live yet' | 'Orders paused' | 'Holiday mode' | 'Under review' |
    'Finish setup' | 'Changes needed' | 'Check shop status' | 'Shop closed';
  view: 'public' | 'preview' | null;
  edit: 'apply' | 'finish' | 'application' | 'profile' | null;
  bank: boolean;
  bankHint: 'Add before payout' | 'Check details' | 'Fix file' | 'Under review' | null;
  documents: boolean;
  fixes: number;
  help: boolean;
  shopping: boolean;
  browse: boolean;
  staff: StaffShortcut | null;
};

async function corrections(db: D1Database, id: string, now: number) {
  const [documents, requests] = await Promise.all([
    readChecklistDocuments(db, id, now), readSellerPayoutFixes(db, id),
  ]);
  const kinds = new Set(documents.filter(doc => doc.currentSubmission && needsDocumentCorrection(doc)).map(doc => doc.kind));
  // A replacement already waiting for staff must not ask the seller to upload it again.
  for (const request of requests) {
    if (request.waitingFor === 'seller') kinds.add(request.kind);
    else kinds.delete(request.kind);
  }
  const bank = kinds.delete('bank_verification');
  return { count: kinds.size, bank };
}

// Only requested on opening the menu. Never serialize readiness checks, bank
// references, review reasons, document IDs or the owner's login details.
export async function sellerAccountMenu(db: D1Database, viewer: Viewer, now = Date.now()): Promise<SellerMenu | null> {
  const id = viewer.sellerId;
  const control = await readControl(db, 'sellerAccountMenu', id, now);
  if (!control.enabled) return null;
  const chosen = (key: SellerMenuChoice) => control.setting.rule.sellerMenu?.includes(key) === true;
  const hints = chosen('hints');
  const [studio, application, shop, fixes, staff] = await Promise.all([
    id ? getStudioReadiness(db, id, now).catch(() => null) : null,
    id ? db.prepare(`SELECT p.application_stage AS stage, p.participation_route AS route, i.review_ready AS ready
      FROM seller_participation_profiles p LEFT JOIN seller_registration_intakes i ON i.seller_id=p.seller_id AND i.user_id=?
      WHERE p.seller_id=?`).bind(viewer.userId, id).first<{stage:string;route:string;ready:number|null}>() : null,
    id && chosen('view') ? getPublicMakerProfile(db, id).catch(() => null) : null,
    id && hints && (chosen('documents') || chosen('bank')) ? corrections(db, id, now).catch(() => null) : null,
    chosen('staff') ? readStaffShortcut(db, viewer.authSubject) : null,
  ]);
  const stage = application?.stage ?? viewer.status;
  const approved = viewer.approvedSeller || (application?.route === 'managed_maker' && viewer.status === 'under_review'
    && (stage === 'approved_for_activation' || stage === 'active'));
  const closed = [stage, viewer.status].some(s => s === 'suspended' || s === 'rejected');
  const changes = viewer.status === 'needs_changes' || stage === 'changes_requested' || stage === 'needs_changes';
  const incomplete = !id || (!approved && !closed && (stage === 'draft' || (application?.ready != null && Number(application.ready) === 0) || changes));
  const orderable = studio?.newOrders && studio.publicProductCount > 0 && approved
    ? await hasOrderableProduct(db, studio).catch(() => null) : false;
  const status: SellerMenu['status'] = closed ? 'Shop closed' : changes && !approved ? 'Changes needed'
    : incomplete ? 'Finish setup' : !approved ? 'Under review'
    : !studio || orderable === null ? 'Check shop status'
    : studio.checks.some(c => c.id === 'holiday') ? 'Holiday mode'
    : studio.checks.some(c => c.id === 'ordersPaused') ? 'Orders paused'
    : orderable ? 'Shop open' : studio.newOrders && studio.publicProductCount > 0 ? 'No items available' : 'Not live yet';
  const bank = Boolean(id && chosen('bank') && !studio?.bankSetupPaused);
  const bankHint = !bank || !hints || closed ? null : fixes?.bank ? 'Fix file' : studio?.bankReminder ? 'Add before payout'
    : studio?.bankStatus === 'pending' ? 'Under review'
    : studio?.bankStatus === 'needs_recheck' || studio?.bankStatus === 'legacy_review_required' ? 'Check details' : null;
  return {
    status,
    view: id && chosen('view') ? shop ? 'public' : 'preview' : null,
    edit: !chosen('edit') ? null : !id ? 'apply' : incomplete ? 'finish' : approved && !closed ? 'profile' : 'application',
    bank, bankHint, documents: chosen('documents'), fixes: chosen('documents') ? fixes?.count ?? 0 : 0,
    help: chosen('help'), shopping: chosen('shopping'), browse: chosen('browse'), staff,
  };
}
