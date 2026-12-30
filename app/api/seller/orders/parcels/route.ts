import { env } from 'cloudflare:workers';
import {
  requireSellerCenterApi,
  SellerCenterAuthorizationError,
} from '@/lib/auth/seller-center';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { ParcelToolError, runParcelTools } from '@/lib/orders/parcel-tools';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });

export async function POST(request: Request) {
  if (!isTrustedMutationRequest(request))
    return reply({ error: 'Open this tool in Seller Studio.' }, 403);
  if (
    new URL(request.url).search ||
    !/^application\/json(?:;|$)/i.test(
      request.headers.get('Content-Type') ?? '',
    )
  )
    return reply({ error: 'Check your parcel choice.' }, 400);
  try {
    const seller = await requireSellerCenterApi();
    if (
      !seller.sellerId ||
      !seller.approvedSeller ||
      request.headers.get(ACTOR_INTENT_HEADER) !== seller.userId
    )
      return reply(
        { error: 'Open Seller Studio with your shop account.' },
        403,
      );
    const db = requireDatabase(env as unknown as { DB?: D1Database });
    const body = await readBoundedJsonObject(request);
    return reply(
      await runParcelTools(db, { ...seller, sellerId: seller.sellerId }, body),
    );
  } catch (error) {
    if (error instanceof SellerCenterAuthorizationError)
      return reply(
        { error: 'Sign in with your shop account again.' },
        error.status,
      );
    if (error instanceof ParcelToolError)
      return reply({ error: error.message }, error.status);
    if (error instanceof SyntaxError || error instanceof BodyTooLargeError)
      return reply({ error: 'Check the details and try again.' }, 400);
    return reply(
      { error: 'We could not check this parcel. Open Orders or try again.' },
      503,
    );
  }
}
