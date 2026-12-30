import { env } from 'cloudflare:workers';
import { getAuthenticatedUser } from '@/app/auth';
import { CustomerAuthorizationError } from '@/lib/auth/customer';
import { requireCustomerIntentApi } from '@/lib/auth/customer-intent';
import { ContactVerificationError } from '@/lib/auth/contact-verification';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { consumeAccountRateLimit, rateLimitJson } from '@/lib/http/rate-limit';
import { AdjustmentError } from '@/lib/orders/adjustment-quote';
import {
  changeOrderAdjustment,
  externalAdjustmentCourier,
} from '@/lib/orders/order-adjustment';
import type { PackingActor } from '@/lib/orders/packing-change';
import { sendPendingOrderUpdates } from '@/lib/email/send-order-updates';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });
async function identity(
  request: Request,
  role: unknown,
  id: string,
): Promise<PackingActor> {
  if (role === 'customer') {
    const customer = await requireCustomerIntentApi(request);
    return {
      role,
      customer: { id: customer.userId, authSubject: customer.authSubject },
      receiptTokenHash: null,
    };
  }
  if (role === 'seller') {
    const user = await getAuthenticatedUser({ readOnly: true });
    if (user) return { role, id, authSubject: user.userId };
  }
  if (role === 'staff') {
    const staff = await requireStaffApi('order.manage', {
      intendedActorId: id,
    });
    if (staff.role === 'super_admin')
      return { role, id: staff.id, authSubject: staff.authSubject };
  }
  throw new AdjustmentError('Reopen this order with the right account.', 403);
}
export async function POST(
  request: Request,
  context: { params: Promise<{ orderNumber: string }> },
) {
  const actorId = request.headers.get(ACTOR_INTENT_HEADER);
  if (!actorId || !isTrustedMutationRequest(request))
    return reply({ error: 'Reopen this order with the right account.' }, 403);
  try {
    const db = requireDatabase(env as unknown as { DB?: D1Database });
    const { role, ...input } = await readBoundedJsonObject(request);
    const actor = await identity(request, role, actorId);
    if (role === 'customer' && input.action !== 'withdraw') {
      const limit = await consumeAccountRateLimit(db, {
        scope: 'order-adjustment:' + actorId,
        limit: 20,
        windowMs: 900000,
      });
      if (!limit.allowed) return rateLimitJson(limit);
    }
    const { orderNumber } = await context.params;
    const result = await changeOrderAdjustment(
      db,
      orderNumber,
      actor,
      input,
      externalAdjustmentCourier(env),
    );
    if (result.replacement)
      await sendPendingOrderUpdates({ orderNumber: result.replacement }).catch(
        () => undefined,
      );
    return reply({ ok: true, ...result });
  } catch (error) {
    if (
      error instanceof AdjustmentError ||
      error instanceof StaffAuthorizationError ||
      error instanceof CustomerAuthorizationError
    )
      return reply({ error: error.message }, error.status);
    if (error instanceof ContactVerificationError)
      return reply(
        {
          error:
            'The buyer needs to verify their account phone and email before replacing this order.',
        },
        409,
      );
    if (error instanceof BodyTooLargeError)
      return reply({ error: 'Request too large.' }, 413);
    if (error instanceof SyntaxError)
      return reply({ error: 'Check the order change.' }, 400);
    return reply(
      {
        error:
          'We could not confirm the change. Refresh the order to check the result. If the price or terms changed, keep the original order and ask again.',
      },
      503,
    );
  }
}
