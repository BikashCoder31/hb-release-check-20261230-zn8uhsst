import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { upgradeMutation } from '@/lib/managed-commerce/upgrade-api';
import {
  saveUpgradeFees,
  saveConversionFees,
  upgradeFeePanel,
} from '@/lib/managed-commerce/upgrade-fees';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const native = request.headers.get('x-hastabazaar-fees') === 'registered';
  return upgradeMutation(
    request,
    async ({ db, environment, intendedActorId, body }) => {
      const staff = await requireStaffApi('business_settings.manage', {
        intendedActorId,
      });
      if (staff.role !== 'super_admin')
        throw new StaffAuthorizationError(
          'Only Super Admin can set upgrade fees.',
          403,
        );
      await (native ? saveConversionFees : saveUpgradeFees)(
        db,
        staff.id,
        environment,
        body,
      );
      return upgradeFeePanel(db, Date.now(), native);
    },
    native ? 'conversion' : 'practice',
  );
}
