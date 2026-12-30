import { readBoundedForm } from '@/lib/http/bounded-body';
import { conversionStorage } from '@/lib/managed-commerce/upgrade-environment';
import {
  requireExistingCustomerApi,
  CustomerAuthorizationError,
} from '@/lib/auth/customer';
import { upgradeMutation } from '@/lib/managed-commerce/upgrade-api';
import {
  sendConversionEvidence,
  conversionPanel,
} from '@/lib/managed-commerce/conversion';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  return upgradeMutation(
    request,
    async ({ db, environment, intendedActorId }) => {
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
      if (
        !/^multipart\/form-data;/i.test(
          request.headers.get('content-type') ?? '',
        )
      )
        throw new RangeError('Choose the files again.');
      const form = await readBoundedForm(request, 21 * 1024 * 1024);
      await sendConversionEvidence(db, ctx, form);
      return conversionPanel(db, ctx);
    },
    'evidence',
  );
}
