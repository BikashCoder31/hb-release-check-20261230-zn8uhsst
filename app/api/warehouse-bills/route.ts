import { env } from 'cloudflare:workers';
import { requireSellerApi, SellerAuthorizationError } from '@/lib/auth/seller';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import {
  decideWarehouseBill,
  WarehouseBillError,
} from '@/lib/orders/warehouse-billing';

const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });

export async function POST(request: Request) {
  const intendedActorId = request.headers.get(ACTOR_INTENT_HEADER);
  if (!intendedActorId || !isTrustedMutationRequest(request))
    return reply({ error: 'Reopen your bill and check it again.' }, 403);
  if (
    new URL(request.url).search ||
    !/^application\/json(?:;|$)/i.test(
      request.headers.get('Content-Type') ?? '',
    )
  )
    return reply({ error: 'Check the bill details.' }, 400);
  try {
    const input = await readBoundedJsonObject(request);
    const db = requireDatabase(env as unknown as { DB?: D1Database });
    if (input.action === 'credit') {
      const staff = await requireStaffApi('order.manage', { intendedActorId });
      if (staff.role !== 'super_admin')
        return reply({ error: 'Only Super Admin can credit a bill.' }, 403);
      return reply({
        receipt: await decideWarehouseBill(db, { staff: staff.id }, input),
      });
    }
    const seller = await requireSellerApi();
    if (seller.userId !== intendedActorId)
      return reply({ error: 'Sign in as the shop owner.' }, 403);
    return reply({ receipt: await decideWarehouseBill(db, seller, input) });
  } catch (error) {
    if (
      error instanceof StaffAuthorizationError ||
      error instanceof SellerAuthorizationError ||
      error instanceof WarehouseBillError
    )
      return reply({ error: error.message }, error.status);
    if (error instanceof BodyTooLargeError || error instanceof SyntaxError)
      return reply({ error: 'Check the bill details.' }, 400);
    return reply(
      {
        error:
          'We could not confirm this change. Check the bill before trying again.',
      },
      503,
    );
  }
}
