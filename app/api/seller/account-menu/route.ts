import { env } from 'cloudflare:workers';
import { requireSellerCenterApi, SellerCenterAuthorizationError } from '@/lib/auth/seller-center';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { sellerAccountMenu } from '@/lib/sellers/account-menu';

export const dynamic = 'force-dynamic';
const reply = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
});

export async function GET(request: Request) {
  try {
    const viewer = await requireSellerCenterApi();
    // Neither header selects an account. They only detect a tab for a previous owner or shop.
    if (request.headers.get(ACTOR_INTENT_HEADER) !== viewer.userId ||
        request.headers.get('X-Hastabazaar-Shop') !== (viewer.sellerId ?? '')) return reply(null, 409);
    const db = requireDatabase(env as unknown as { DB?: D1Database });
    const menu = await sellerAccountMenu(db, viewer);
    const current = await requireSellerCenterApi();
    if (viewer.userId !== current.userId || viewer.sellerId !== current.sellerId ||
        viewer.authSubject !== current.authSubject || viewer.status !== current.status ||
        viewer.approvedSeller !== current.approvedSeller || viewer.hasSecurityWorkspaceRole !== current.hasSecurityWorkspaceRole)
      return reply(null, 409);
    return reply({ menu });
  } catch (error) {
    return reply(null, error instanceof SellerCenterAuthorizationError ? error.status : 503);
  }
}
