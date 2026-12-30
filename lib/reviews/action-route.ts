import { env } from 'cloudflare:workers';
import { CustomerAuthorizationError } from '@/lib/auth/customer';
import { requireCustomerIntentApi } from '@/lib/auth/customer-intent';
import { CustomerScopeError } from '@/lib/auth/customer-scope';
import { requireStaffIntentApi } from '@/lib/auth/staff-intent';
import { StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { consumeAuthenticatedPublicRateLimit, rateLimitJson } from '@/lib/http/rate-limit';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { OfferError } from '@/lib/products/offer-support';
import { ReviewActionError, saveReviewAction } from './actions';
import { helpfulStates } from './tools';

const reply = (body: unknown, status = 200) => Response.json(body, {status, headers: {'Cache-Control': 'private, no-store'}});

export async function reviewActionRequest(request: Request, context: {params: Promise<{id: string}>}, staff: boolean) {
  if (!isTrustedMutationRequest(request) || !request.headers.get(ACTOR_INTENT_HEADER))
    return reply({error: 'Reopen the page and check your account.'}, 403);
  try {
    const actor = staff ? (await requireStaffIntentApi(request, 'product.review')).id : (await requireCustomerIntentApi(request)).userId;
    const db = requireDatabase(env as unknown as {DB?: D1Database});
    const limit = await consumeAuthenticatedPublicRateLimit(db, request, {scope: 'review-actions:' + actor, limit: 60, windowMs: 60_000});
    if (!limit.allowed) return rateLimitJson(limit);
    const {id} = await context.params;
    const data = await readBoundedJsonObject(request);
    await saveReviewAction(db, actor, id, data, staff);
    if (data.kind === 'helpful') {
      const state = (await helpfulStates(db, [id], actor)).get(id);
      return state ? reply({state}) : reply({error: 'Refresh to see the latest reviews.'}, 409);
    }
    return reply({saved: true});
  } catch (error) {
    if (error instanceof CustomerAuthorizationError || error instanceof CustomerScopeError ||
        error instanceof StaffAuthorizationError || error instanceof ReviewActionError || error instanceof OfferError)
      return reply({error: error.message}, error.status);
    if (error instanceof BodyTooLargeError || error instanceof SyntaxError)
      return reply({error: 'Check your choices and try again.'}, 400);
    return reply({error: 'We could not confirm this change. Try again with the same choices.'}, 503);
  }
}
