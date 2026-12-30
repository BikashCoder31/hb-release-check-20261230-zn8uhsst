import {
  requireCustomerApi,
  CustomerAuthorizationError,
} from '@/lib/auth/customer';
import { upgradeMutation } from '@/lib/managed-commerce/upgrade-api';
import { changeUpgradeReview } from '@/lib/managed-commerce/upgrade-review';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return upgradeMutation(
    request,
    async ({ db, environment, intendedActorId, body }) => {
      const actor = await requireCustomerApi();
      const sellerId = request.headers.get('x-hastabazaar-shop');
      if (!sellerId || actor.userId !== intendedActorId)
        throw new CustomerAuthorizationError(
          'Reopen this check from your own shop.',
          403,
        );
      return changeUpgradeReview(
        db,
        {
          actorId: actor.userId,
          sellerId,
          environment,
          now: Date.now(),
          staff: false,
        },
        body,
      );
    },
    'assessment',
  );
}
