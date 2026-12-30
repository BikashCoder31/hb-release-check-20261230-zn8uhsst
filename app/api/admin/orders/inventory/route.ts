import { env } from 'cloudflare:workers';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import {
  changeInventory,
  InventoryError,
} from '@/lib/orders/warehouse-inventory';

export const dynamic = 'force-dynamic';
function reply(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
}
export async function POST(request: Request) {
  const intendedActorId = request.headers.get(ACTOR_INTENT_HEADER);
  if (!intendedActorId || !isTrustedMutationRequest(request))
    return reply({ error: 'Reopen warehouse stock in the admin area.' }, 403);
  try {
    const staff = await requireStaffApi('order.manage', { intendedActorId });
    if (staff.role !== 'super_admin')
      return reply(
        { error: 'Only Super Admin can manage warehouse stock.' },
        403,
      );
    if (
      new URL(request.url).search ||
      !/^application\/json(?:;|$)/i.test(
        request.headers.get('Content-Type') ?? '',
      )
    )
      return reply({ error: 'Check the stock details.' }, 400);
    const db = requireDatabase(env as unknown as { DB?: D1Database });
    const receipt = await changeInventory(
      db,
      staff.id,
      await readBoundedJsonObject(request),
    );
    return reply({ receipt });
  } catch (error) {
    if (error instanceof StaffAuthorizationError)
      return reply({ error: 'Sign in as Super Admin again.' }, error.status);
    if (error instanceof InventoryError)
      return reply({ error: error.message }, error.status);
    if (error instanceof BodyTooLargeError || error instanceof SyntaxError)
      return reply({ error: 'Check the details and try again.' }, 400);
    return reply(
      {
        error:
          'We could not verify this action. Check the receipt list before trying again.',
      },
      503,
    );
  }
}
