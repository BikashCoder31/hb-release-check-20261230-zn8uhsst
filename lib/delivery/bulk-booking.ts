import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { ParcelConflictError } from '../checkout/parcel-cash-allocation';
import { bookingBlock, type BookingTarget } from './booking-choice';

const validId = (id: unknown) =>
  typeof id === 'string' && !!id && id.length <= 191;
const key = ({ orderId, sellerId }: BookingTarget) =>
  JSON.stringify([orderId, sellerId]);

// Each courier request still owns its own receipt. A partial success must never
// book a second courier for the first parcel. Keep the whole reviewed selection
// on each new request, including rows that were already booked.
export async function bulkBookingAccess(
  db: D1Database,
  actor: string,
  target: BookingTarget,
  batch: unknown,
  now = Date.now(),
) {
  if (batch === undefined) return undefined;
  if (
    !Array.isArray(batch) ||
    batch.length < 2 ||
    batch.length > 20 ||
    !batch.every(
      (row) => row && validId(row.orderId) && validId(row.sellerId),
    ) ||
    new Set(batch.map(key)).size !== batch.length ||
    !batch.some((row) => key(row) === key(target))
  )
    throw new ParcelConflictError('Choose the parcels in Dispatch again.');
  const access = await readControl(db, 'bulkBooking', null, now);
  const staff = await staffMutationGuard(
    db,
    actor,
    'order.manage',
    ParcelConflictError,
  );
  for (const parcel of batch) {
    const message = bookingBlock(
      access.setting.rule,
      parcel.sellerId,
      staff.role === 'super_admin',
      batch.length,
    );
    if (message) throw new ParcelConflictError(message);
  }
  return {
    revision: 'bulk:' + (access.setting.revision ?? 'default'),
    guards: () => [...access.guards(), ...staff.statements],
  };
}
