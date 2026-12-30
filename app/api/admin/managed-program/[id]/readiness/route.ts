import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { upgradeMutation } from '@/lib/managed-commerce/upgrade-api';
import { changeUpgradeReview } from '@/lib/managed-commerce/upgrade-review';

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
      if (
        actor.role !== 'super_admin' ||
        request.headers.get('x-hastabazaar-shop') !== sellerId
      )
        throw new StaffAuthorizationError(
          'Open this shop with Super Admin access to check the request.',
          403,
        );
      return changeUpgradeReview(
        db,
        {
          actorId: actor.id,
          sellerId,
          environment,
          now: Date.now(),
          staff: true,
        },
        body,
      );
    },
    'assessment',
  );
}
