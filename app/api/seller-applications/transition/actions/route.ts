import {
  requireCustomerApi,
  CustomerAuthorizationError,
} from '@/lib/auth/customer';
import { practiceMutation } from '@/lib/managed-commerce/upgrade-api';
import { changeUpgradeHelp } from '@/lib/managed-commerce/upgrade-assistance';
import { ownerUpgradeAction } from '@/lib/managed-commerce/upgrade-receipt';

export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return practiceMutation(
    request,
    async ({ db, environment, intendedActorId, body }) => {
      const owner = await requireCustomerApi();
      const seller = await db
        .prepare('SELECT id FROM seller_profiles WHERE user_id=?')
        .bind(owner.userId)
        .first<{ id: string }>();
      if (
        owner.userId !== intendedActorId ||
        !seller ||
        request.headers.get('x-hastabazaar-shop') !== seller.id
      )
        throw new CustomerAuthorizationError(
          'Reopen this request from your own shop.',
          403,
        );
      const ctx = {
        sellerId: seller.id,
        actorId: owner.userId,
        environment,
        now: Date.now(),
      };
      if (body.action === 'grant' || body.action === 'revoke')
        await changeUpgradeHelp(db, ctx, body);
      else await ownerUpgradeAction(db, ctx, body);
    },
  );
}
