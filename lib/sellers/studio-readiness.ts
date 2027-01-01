import { firstBankAccess, readBankReminder, waitForApproval } from './bank-options';
import { readControl } from '../control-centre/access';
import { readShopHolidays } from './holiday-mode';
import { getSellerReadiness, type SellerReadiness, type SellerReadinessCheck } from './readiness';

// Present what a buyer can do now. Leave commercial eligibility separate:
// an existing payment or a return must not be blocked by a break.
export async function getStudioReadiness(db: D1Database, sellerId: string, now = Date.now()): Promise<SellerReadiness> {
  const readiness = await getSellerReadiness(db, sellerId, now);
  if (readiness.bankStatus==='missing') {
    const [access,reminder]=await Promise.all([
      firstBankAccess(db,sellerId,now).catch(()=>null),
      readBankReminder(db,sellerId,now,readiness.bankMilestone??'registration').catch(()=>null),
    ]);
    readiness.bankReminder=access?.enabled?reminder:null;
    readiness.bankSetupPaused=!access?.enabled;
    if(!access?.enabled) {
      const detail=access?waitForApproval:'We couldn’t check bank setup. Open Earnings to try again.';
      readiness.checks=readiness.checks.map(check=>check.id==='bank'?{...check,detail,nextActor:'Hastabazaar',status:'waiting_review'}:check);
      readiness.blockers=readiness.blockers.map(blocker=>blocker.sourceId==='bank'?{...blocker,reason:detail,nextActor:'Hastabazaar'}:blocker);
    }
  }
  if (!readiness.newOrders) return readiness;
  const [orders, holiday] = await Promise.all([
    readControl(db, 'orders', sellerId, now), readShopHolidays(db, [sellerId]),
  ]);
  if (orders.enabled && !holiday.paused) return readiness;
  const check: SellerReadinessCheck = {
    ...(orders.enabled ? {
      id: 'holiday', label: 'Holiday Mode', detail: 'The shop owner paused new orders in Holiday Mode.',
      nextActor: 'Seller', ownerHref: '/seller/profile#holiday-heading',
      staffHref: '/admin/sellers/' + encodeURIComponent(sellerId) + '#seller-readiness',
    } : {
      id: 'ordersPaused', label: 'New orders paused', detail: 'Hastabazaar has paused new orders across all shops.',
      nextActor: 'Super Admin', ownerHref: '/seller/orders', staffHref: '/admin/control-centre',
    }),
    status: 'action_needed', sourceId: orders.enabled ? 'holiday' : 'ordersPaused',
    reviewedAt: null, reviewedBy: null,
  };
  return { ...readiness, newOrders: false, checks: [...readiness.checks, check],
    blockers: [...readiness.blockers, { capability: 'newOrders', sourceId: check.id, reason: check.detail,
      nextActor: check.nextActor, href: check.ownerHref }] };
}
