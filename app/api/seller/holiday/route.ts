import { env } from 'cloudflare:workers';
import { requireSellerCenterApi, SellerCenterAuthorizationError } from '@/lib/auth/seller-center';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { HolidayError, saveShopHoliday } from '@/lib/sellers/holiday-mode';

export const dynamic = 'force-dynamic';

export async function PATCH(request: Request) {
  const reply = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  if (!isTrustedMutationRequest(request)) return reply({ error: 'Open Shop profile and try again.' }, 403);
  try {
    const actor = await requireSellerCenterApi();
    if (!actor.sellerId || request.headers.get(ACTOR_INTENT_HEADER) !== actor.userId)
      return reply({ error: 'Your account changed. Open your shop again.' }, 403);
    const db = requireDatabase(env as unknown as { DB?: D1Database });
    const body = await readBoundedJsonObject(request);
    const state = await saveShopHoliday(db, { ...actor, sellerId: actor.sellerId }, body);
    return reply({ state });
  } catch (error) {
    if (error instanceof SellerCenterAuthorizationError || error instanceof HolidayError)
      return reply({ error: error.message }, error.status);
    if (error instanceof BodyTooLargeError) return reply({ error: error.message }, 413);
    if (error instanceof SyntaxError) return reply({ error: 'Check your choice and try again.' }, 400);
    return reply({ error: 'We could not check your shop. Refresh to see if your change was saved.' }, 503);
  }
}
