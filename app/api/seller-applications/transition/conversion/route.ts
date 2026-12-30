import { conversionStorage } from '@/lib/managed-commerce/upgrade-environment';
import {
  requireExistingCustomerApi,
  CustomerAuthorizationError,
} from '@/lib/auth/customer';
import { upgradeMutation } from '@/lib/managed-commerce/upgrade-api';
import {
  changeConversion,
  conversionPanel,
} from '@/lib/managed-commerce/conversion';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return upgradeMutation(
    request,
    async ({ db, environment, intendedActorId, body }) => {
      const actor = await requireExistingCustomerApi();
      const sellerId = request.headers.get('x-hastabazaar-shop');
      if (!sellerId || actor.userId !== intendedActorId)
        throw new CustomerAuthorizationError('Reopen your own shop.', 403);
      const ctx = {
        sellerId,
        actorId: actor.userId,
        environment,
        storage: conversionStorage(),
        now: Date.now(),
        role: 'owner' as const,
      };
      await changeConversion(db, ctx, body);
      return conversionPanel(db, ctx);
    },
    'conversion',
  );
}
