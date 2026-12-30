import { allowed, type Rule } from '../control-centre/features';

export type BookingTarget = { orderId: string; sellerId: string };

export function bookingBatch(parcels: readonly BookingTarget[]) {
  return parcels.length > 1
    ? { batch: parcels.map(({ orderId, sellerId }) => ({ orderId, sellerId })) }
    : {};
}

export function bookingRoleBlock(rule: Rule, superAdmin: boolean) {
  return rule.superAdminOnly && !superAdmin
    ? 'Only Super Admin can book several pickups. Choose one parcel.'
    : null;
}

export function bookingBlock(
  rule: Rule,
  sellerId: string,
  superAdmin: boolean,
  count: number,
) {
  if (count < 2) return null;
  if (!allowed(rule, sellerId))
    return 'Book this shop’s parcels one at a time.';
  const roleBlock = bookingRoleBlock(rule, superAdmin);
  if (roleBlock) return roleBlock;
  if (count > rule.batchLimit!)
    return 'Choose up to ' + rule.batchLimit + ' parcels at a time.';
  return null;
}
