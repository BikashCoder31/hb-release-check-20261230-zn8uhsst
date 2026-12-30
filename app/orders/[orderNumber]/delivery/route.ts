import { env } from 'cloudflare:workers';
import { ContactVerificationError } from '@/lib/auth/contact-verification';
import { CustomerAuthorizationError } from '@/lib/auth/customer';
import { requireCustomerIntentApi } from '@/lib/auth/customer-intent';
import { requireDatabase } from '@/lib/db/d1';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import {
  changeDelivery,
  DeliveryChangeError,
} from '@/lib/orders/delivery-change';

export const dynamic = 'force-dynamic';
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  });

export async function POST(
  request: Request,
  context: { params: Promise<{ orderNumber: string }> },
) {
  if (
    !isTrustedMutationRequest(request) ||
    !request.headers.get(ACTOR_INTENT_HEADER)
  )
    return reply(
      { error: 'Open this order again with the account you used to buy it.' },
      403,
    );
  try {
    const actor = await requireCustomerIntentApi(request);
    const input = await readBoundedJsonObject(request);
    const result = await changeDelivery(
      requireDatabase(env as unknown as { DB?: D1Database }),
      (await context.params).orderNumber,
      actor,
      input,
    );
    return reply(result);
  } catch (error) {
    if (
      error instanceof DeliveryChangeError ||
      error instanceof CustomerAuthorizationError
    )
      return reply({ error: error.message }, error.status);
    if (error instanceof ContactVerificationError)
      return reply(
        {
          error:
            'Check your account email and phone. Contact support if they changed since checkout.',
        },
        error.status,
      );
    if (error instanceof BodyTooLargeError)
      return reply({ error: 'The request is too large.' }, 413);
    if (error instanceof SyntaxError)
      return reply({ error: 'Check the delivery details.' }, 400);
    return reply(
      {
        error:
          'We could not check the delivery details. Refresh the order before trying again.',
      },
      503,
    );
  }
}
