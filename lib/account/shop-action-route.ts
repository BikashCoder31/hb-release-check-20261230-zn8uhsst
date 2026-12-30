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
import {
  consumeAuthenticatedPublicRateLimit,
  rateLimitJson,
} from '@/lib/http/rate-limit';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import {
  reportShop,
  reviewShopReport,
  ShopReportError,
} from '@/lib/sellers/shop-reports';
import { CollectionError, saveCollection } from './collections';

export const accountReply = (result: unknown, status = 200) =>
  Response.json(result, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });

export async function shopAction(
  request: Request,
  kind: 'collection' | 'report' | 'review',
) {
  if (
    !isTrustedMutationRequest(request) ||
    !request.headers.get(ACTOR_INTENT_HEADER)
  )
    return accountReply(
      { error: 'Open this page again to check your account.' },
      403,
    );
  try {
    const actor =
      kind === 'review'
        ? (await requireStaffIntentApi(request, 'case.manage')).id
        : (await requireCustomerIntentApi(request)).userId;
    const db = requireDatabase(env as { DB?: D1Database });
    const limit = await consumeAuthenticatedPublicRateLimit(db, request, {
      scope: 'shop-' + kind + ':' + actor,
      limit: kind === 'report' ? 10 : 60,
      windowMs: 60_000,
    });
    if (!limit.allowed) return rateLimitJson(limit);
    const save =
      kind === 'collection'
        ? saveCollection
        : kind === 'report'
          ? reportShop
          : reviewShopReport;
    await save(db, actor, await readBoundedJsonObject(request));
    return accountReply({ saved: true });
  } catch (error) {
    if (
      error instanceof CustomerAuthorizationError ||
      error instanceof CustomerScopeError ||
      error instanceof StaffAuthorizationError ||
      error instanceof CollectionError ||
      error instanceof ShopReportError
    )
      return accountReply({ error: error.message }, error.status);
    if (error instanceof SyntaxError || error instanceof BodyTooLargeError)
      return accountReply({ error: 'Check your choices and try again.' }, 400);
    return accountReply(
      {
        error:
          'We could not confirm your change. Try again with the same choices.',
      },
      503,
    );
  }
}
