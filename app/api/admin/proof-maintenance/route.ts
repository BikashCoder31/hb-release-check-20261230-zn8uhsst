import { env } from 'cloudflare:workers';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import {
  securityMutation,
  freshPassword,
  liveActorGuards,
  SecurityRequestError,
} from '@/lib/security/request';
import {
  saveProofMaintenance,
  ProofConflict,
} from '@/lib/sellers/proof-maintenance';
import type { SellerProofBindings } from '@/lib/sellers/proof-storage';
import { practiceProofRecovery } from '@/lib/sellers/proof-practice';
import {
  canPractise,
  localServiceChecksAllowed,
  type LocalServiceCheckBindings,
} from '@/lib/staging/service-checks';

export const dynamic = 'force-dynamic';

const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });

// Read-only, local practice. The POST route remains the only way to check
// configured keys or act on a submitted document.
export async function GET(request: Request) {
  const bindings = env as LocalServiceCheckBindings & { DB?: D1Database };
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const intendedActorId = request.headers.get('x-hastabazaar-actor');
  const unavailable = () =>
    json({ error: 'Practice is only available in the local preview.' }, 404);
  if (
    !localServiceChecksAllowed(bindings) ||
    url.origin !== bindings.APP_ORIGIN
  )
    return unavailable();
  if (
    url.search ||
    !intendedActorId ||
    (origin && origin !== url.origin) ||
    request.headers.get('sec-fetch-site') === 'cross-site'
  )
    return json(
      { error: 'Reopen document practice in the local preview.' },
      403,
    );
  try {
    const db = requireDatabase(bindings);
    if (!canPractise(db, bindings)) return unavailable();
    const staff = await requireStaffApi('business_settings.manage', {
      intendedActorId,
    });
    if (staff.role !== 'super_admin' || staff.id !== intendedActorId)
      return json({ error: 'Sign in as a Super Admin to continue.' }, 403);
    const result = await practiceProofRecovery();
    return canPractise(db, bindings) ? json(result) : unavailable();
  } catch (error) {
    if (error instanceof StaffAuthorizationError)
      return json({ error: error.message }, error.status);
    return json(
      {
        error:
          'Practice stopped. Ask the server owner to check the local preview.',
      },
      503,
    );
  }
}

export async function POST(request: Request) {
  try {
    const intendedActorId = request.headers.get('x-hastabazaar-actor');
    if (!intendedActorId)
      return json({ error: 'Reopen the document list.' }, 403);
    if (new URL(request.url).search)
      return json(
        { error: 'Use the document form without extra link details.' },
        400,
      );
    if (
      !/^application\/json(?:;|$)/i.test(
        request.headers.get('content-type') ?? '',
      )
    )
      return json(
        { error: 'Use the document form to send this request.' },
        415,
      );
    const { actor, db, data } = await securityMutation(
      request,
      'proof-maintenance',
    );
    if (
      actor.id !== intendedActorId ||
      actor.role !== 'super_admin' ||
      !actor.sessionHash ||
      actor.raw?.accountId !== actor.id ||
      actor.raw.userId !== actor.authSubject
    )
      return json({ error: 'Sign in as a Super Admin to continue.' }, 403);
    const staff = await requireStaffApi('business_settings.manage', {
      intendedActorId,
    });
    if (actor.id !== staff.id || staff.role !== 'super_admin')
      return json({ error: 'Reopen this page as a Super Admin.' }, 403);
    const { password, ...command } = data;
    if (typeof password !== 'string' || !password || password.length > 1024)
      return json({ error: 'Enter your current password.' }, 422);
    const proof = await freshPassword(db, actor, password);
    await saveProofMaintenance(
      db,
      env as SellerProofBindings,
      staff.id,
      command,
      () => liveActorGuards(db, actor, proof.hash),
    );
    return json({ saved: true });
  } catch (error) {
    if (
      error instanceof SecurityRequestError ||
      error instanceof StaffAuthorizationError
    )
      return json({ error: error.message }, error.status);
    if (error instanceof ProofConflict)
      return json({ error: error.message }, 409);
    return json(
      { error: 'Refresh the list and check the history before trying again.' },
      503,
    );
  }
}
