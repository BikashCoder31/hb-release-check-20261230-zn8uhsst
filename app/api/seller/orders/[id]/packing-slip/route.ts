import { env } from 'cloudflare:workers';
import {
  requireSellerCenterApi,
  SellerCenterAuthorizationError,
} from '@/lib/auth/seller-center';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { sellerPackingSlip } from '@/lib/orders/packing-slip';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const viewer = await requireSellerCenterApi(),
      { id } = await context.params;
    if (
      !viewer.sellerId ||
      !viewer.approvedSeller ||
      request.headers.get(ACTOR_INTENT_HEADER) !== viewer.userId
    )
      return reply(
        { error: 'Reopen this order with the current shop account.' },
        403,
      );
    if (!id || id.length > 191 || new URL(request.url).search)
      return reply({ error: 'Open this parcel from Seller Studio.' }, 400);
    const slip = await sellerPackingSlip(
      requireDatabase(env as unknown as { DB?: D1Database }),
      id,
      { ...viewer, sellerId: viewer.sellerId },
    );
    return slip
      ? reply(slip)
      : reply(
          {
            error:
              'The packing slip is unavailable. Refresh the order and check for a pause or a packing request.',
          },
          404,
        );
  } catch (error) {
    if (error instanceof SellerCenterAuthorizationError)
      return reply(
        { error: 'Reopen Seller Studio with the shop account.' },
        error.status,
      );
    return reply(
      {
        error:
          'We could not check the packing slip. Refresh the order and try again.',
      },
      503,
    );
  }
}
