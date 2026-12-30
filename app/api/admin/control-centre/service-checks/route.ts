import { env } from 'cloudflare:workers';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import {
  checkServiceAccess,
  ServiceAccessError,
  type ServiceBindings,
} from '@/lib/control-centre/service-checks';
import { canPractise } from '@/lib/staging/service-checks';
import { runLocalMailCheck } from '@/lib/email/local-mail-check';
import { runPaymentCheck } from '@/lib/payments/local-check';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { readBoundedBody, BodyTooLargeError } from '@/lib/http/bounded-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';

export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
const denied = () =>
  json(
    {
      error:
        'Open Service checks as a Super Admin in the checked local preview.',
    },
    403,
  );
const invalid = () =>
  json({ error: 'Choose a payment or email check on this page.' }, 400);

// These exercises accept no recipient, amount, provider, order or account.
export async function POST(request: Request) {
  try {
    const url = new URL(request.url);
    const actor = request.headers.get(ACTOR_INTENT_HEADER);
    if (
      !actor ||
      url.origin !== 'http://localhost:3018' ||
      request.headers.get('origin') !== url.origin ||
      !isTrustedMutationRequest(request, url.origin, '')
    )
      return denied();
    if (url.search || url.hash || url.username || url.password)
      return invalid();
    if (
      !/^application\/json(?:;|$)/i.test(
        request.headers.get('content-type') ?? '',
      )
    )
      return json({ error: 'Use the check button on this page.' }, 415);
    const staff = await requireStaffApi('business_settings.manage', {
      intendedActorId: actor,
    });
    if (staff.role !== 'super_admin' || staff.id !== actor) return denied();
    const bindings = env as ServiceBindings;
    const db = requireDatabase(bindings);
    if (!canPractise(db, bindings)) return denied();
    const data: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        await readBoundedBody(request, 128),
      ),
    );
    if (
      !data ||
      typeof data !== 'object' ||
      Object.keys(data).length !== 1 ||
      !Object.hasOwn(data, 'task')
    )
      return invalid();
    const { task } = data as { task: unknown };
    if (task !== 'payment' && task !== 'email') return invalid();
    await checkServiceAccess(db, actor);
    const result =
      task === 'payment'
        ? await runPaymentCheck(db, bindings)
        : await runLocalMailCheck(bindings);
    await checkServiceAccess(db, actor);
    if (!canPractise(db, bindings)) return denied();
    return json({ task, checkedAt: Date.now(), result });
  } catch (error) {
    if (
      error instanceof StaffAuthorizationError ||
      error instanceof ServiceAccessError
    )
      return denied();
    if (error instanceof BodyTooLargeError)
      return json({ error: 'Open the page and choose one check.' }, 413);
    if (error instanceof SyntaxError) return invalid();
    return json(
      {
        error:
          'The local check could not finish. Reload the page and try again.',
      },
      503,
    );
  }
}
