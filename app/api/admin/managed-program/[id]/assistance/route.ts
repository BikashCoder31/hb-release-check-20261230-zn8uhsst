import { requireStaffApi } from '@/lib/auth/staff';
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
