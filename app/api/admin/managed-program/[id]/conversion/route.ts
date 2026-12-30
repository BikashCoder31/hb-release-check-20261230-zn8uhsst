import { conversionStorage } from '@/lib/managed-commerce/upgrade-environment';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { upgradeMutation } from '@/lib/managed-commerce/upgrade-api';
import {
  changeConversion,
  conversionPanel,
} from '@/lib/managed-commerce/conversion';
export const dynamic = 'force-dynamic';
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return upgradeMutation(
    request,
    async ({ db, environment, intendedActorId, body }) => {
      const actor = await requireStaffApi('seller.application.review', {
        intendedActorId,
      });
      const sellerId = (await params).id;
      if (request.headers.get('x-hastabazaar-shop') !== sellerId)
        throw new StaffAuthorizationError('Reopen this shop.', 403);
      const ctx = {
        sellerId,
        actorId: actor.id,
        role: actor.role,
        environment,
        storage: conversionStorage(),
        now: Date.now(),
      };
      await changeConversion(db, ctx, body);
      return conversionPanel(db, ctx);
    },
    'conversion',
  );
}
