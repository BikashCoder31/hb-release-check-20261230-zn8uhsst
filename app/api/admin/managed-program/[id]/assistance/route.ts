import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { practiceMutation } from '@/lib/managed-commerce/upgrade-api';
import { changeUpgradeHelp } from '@/lib/managed-commerce/upgrade-assistance';

export const dynamic = 'force-dynamic';
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return practiceMutation(
    request,
    async ({ db, environment, intendedActorId, body }) => {
      const actor = await requireStaffApi('seller.application.review', {
        intendedActorId,
      });
      if (actor.role !== 'admin')
        throw new StaffAuthorizationError(
          'Only the Admin chosen by this maker can send a draft.',
          403,
        );
      await changeUpgradeHelp(
        db,
        {
          sellerId: (await params).id,
          actorId: actor.id,
          environment,
          now: Date.now(),
        },
        body,
        true,
      );
    },
  );
}
