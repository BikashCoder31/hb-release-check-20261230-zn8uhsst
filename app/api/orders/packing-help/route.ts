import { env } from 'cloudflare:workers';
import { requireSellerApi, SellerAuthorizationError } from '@/lib/auth/seller';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { requireDatabase } from '@/lib/db/d1';
import {
  changePackingHelp,
  PackingHelpConflict,
} from '@/lib/orders/packing-help';
import { FulfillmentConflictError } from '@/lib/db/repositories/fulfillment';

export const dynamic = 'force-dynamic';
const reply = (value: unknown, status: number) =>
  Response.json(value, {
    status,
    headers: { 'cache-control': 'private, no-store' },
  });
export async function POST(request: Request) {
  if (!isTrustedMutationRequest(request))
    return reply({ error: 'Open this order again.' }, 403);
  try {
    const body = await readBoundedJsonObject(request);
    const { action, orderId, sellerId, revision } = body;
    if (
      Object.keys(body).length !== 4 ||
      typeof action !== 'string' ||
      !['invite', 'revoke', 'start'].includes(action) ||
      typeof orderId !== 'string' ||
      !orderId ||
      orderId.length > 191 ||
      typeof sellerId !== 'string' ||
      !sellerId ||
      sellerId.length > 191 ||
      typeof revision !== 'string' ||
      !/^([0-9a-f]{64})$/.test(revision)
    )
      return reply({ error: 'Check the order and try again.' }, 400);
    const staff =
      action === 'start' ? await requireStaffApi('order.manage') : null;
    const seller = staff ? null : await requireSellerApi();
    const id = staff?.id ?? seller!.userId;
    if (
      (seller && seller.sellerId !== sellerId) ||
      request.headers.get(ACTOR_INTENT_HEADER) !== id
    )
      return reply(
        { error: 'Your account changed. Open this order again.' },
        403,
      );
    await changePackingHelp(
      requireDatabase(env as unknown as { DB?: D1Database }),
      {
        role: staff ? 'staff' : 'seller',
        id,
        authSubject: staff?.authSubject ?? seller!.authSubject,
      },
      orderId,
      sellerId,
      action,
      revision,
    );
    return reply({ ok: true }, 200);
  } catch (error) {
    if (
      error instanceof SellerAuthorizationError ||
      error instanceof StaffAuthorizationError
    )
      return reply(
        { error: 'Open the order with the right account.' },
        error.status,
      );
    if (error instanceof SyntaxError || error instanceof BodyTooLargeError)
      return reply({ error: 'Check the order and try again.' }, 400);
    if (
      error instanceof PackingHelpConflict ||
      error instanceof FulfillmentConflictError
    )
      return reply({ error: error.message }, 409);
    return reply(
      {
        error:
          'We could not check the result. Refresh to see the latest history.',
      },
      503,
    );
  }
}
