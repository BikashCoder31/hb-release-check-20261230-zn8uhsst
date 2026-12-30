import { env } from 'cloudflare:workers';
import { getAuthenticatedUser } from '@/app/auth';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import {
  hashOpaqueToken,
  readCookie,
  RECEIPT_COOKIE,
} from '@/lib/cart/session';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import { readOrderCustomerIntent } from '@/lib/orders/customer-intent';
import {
  changePacking,
  PackingChangeError,
  type PackingActor,
} from '@/lib/orders/packing-change';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function resolveActor(
  request: Request,
  role: unknown,
): Promise<PackingActor> {
  const intendedActorId = request.headers.get(ACTOR_INTENT_HEADER);
  if (intendedActorId !== null && role === 'customer') {
    const intent = await readOrderCustomerIntent(request);
    if (!intent.ok) throw new PackingChangeError(intent.error, intent.status);
    const token = readCookie(request, RECEIPT_COOKIE);
    return {
      role,
      customer: intent.customer
        ? {
            id: intent.customer.userId,
            authSubject: intent.customer.authSubject,
          }
        : null,
      receiptTokenHash: token ? await hashOpaqueToken(token) : null,
    };
  }
  if (intendedActorId && role === 'seller') {
    // The transaction must match this subject and the exact active seller owner.
    const user = await getAuthenticatedUser({ readOnly: true });
    if (user) return { role, id: intendedActorId, authSubject: user.userId };
  }
  if (intendedActorId && role === 'staff') {
    const staff = await requireStaffApi('order.manage', { intendedActorId });
    if (staff.role === 'super_admin')
      return { role, id: staff.id, authSubject: staff.authSubject };
  }
  throw new PackingChangeError(
    'Open the order again with the right account.',
    403,
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ orderNumber: string }> },
) {
  if (!isTrustedMutationRequest(request))
    return reply({ error: 'Request origin was not accepted.' }, 403);
  try {
    const { role, ...input } = await readBoundedJsonObject(request);
    const actor = await resolveActor(request, role);
    await changePacking(
      requireDatabase(env as unknown as { DB?: D1Database }),
      (await context.params).orderNumber,
      actor,
      input,
    );
    return reply({ ok: true });
  } catch (error) {
    if (
      error instanceof StaffAuthorizationError ||
      error instanceof PackingChangeError
    )
      return reply({ error: error.message }, error.status);
    if (error instanceof BodyTooLargeError)
      return reply({ error: 'Request too large.' }, 413);
    if (error instanceof SyntaxError)
      return reply({ error: 'Check the packing choice.' }, 400);
    return reply(
      {
        error:
          'We could not check the result. Refresh this order before trying again.',
      },
      503,
    );
  }
}
