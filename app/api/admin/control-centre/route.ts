import {
  freshPassword,
  liveActorGuards,
  securityActor,
  SecurityRequestError,
} from '@/lib/security/request';
import {
  consumeAuthenticationRateLimit,
  rateLimitJson,
} from '@/lib/http/rate-limit';
import {
  isFeature,
  needsConfirmation,
  parseRule,
} from '@/lib/control-centre/features';
import type { SellerProofBindings } from '@/lib/sellers/proof-storage';
import { env } from 'cloudflare:workers';
import { requireStaffApi, StaffAuthorizationError } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import { BodyTooLargeError } from '@/lib/http/bounded-body';
import { readBoundedJsonObject } from '@/lib/http/form-json-body';
import { isTrustedMutationRequest } from '@/lib/http/request-security';
import {
  ControlConflict,
  controlPanel,
  saveControl,
} from '@/lib/control-centre/management';

export const dynamic = 'force-dynamic';
function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(request: Request) {
  if (!isTrustedMutationRequest(request))
    return json({ error: 'Open the Control Centre to make changes.' }, 403);
  const intendedActorId = request.headers.get('x-hastabazaar-actor');
  if (!intendedActorId)
    return json({ error: 'Reopen the Control Centre.' }, 400);
  try {
    const staff = await requireStaffApi('business_settings.manage', {
      intendedActorId,
    });
    if (staff.role !== 'super_admin')
      return json({ error: 'Super Admin access is required.' }, 403);
    const db = requireDatabase(env as { DB?: D1Database });
    const { password, expectsReview, ...change } =
      await readBoundedJsonObject(request);
    const guards: D1PreparedStatement[] = [];
    if (!isFeature(change.key)) throw new RangeError('Choose a feature.');
    const deciding = Object.hasOwn(change, 'decision');
    if (
      deciding ||
      needsConfirmation(
        change.key,
        parseRule(change.key, change.rule),
        change.starts === null ? null : Number(change.starts),
      )
    ) {
      if (typeof password !== 'string' || !password || password.length > 1024)
        return json(
          { error: 'Enter your password to confirm this change.' },
          403,
        );
      if (!deciding && typeof expectsReview !== 'boolean')
        throw new RangeError('Preview this change again.');
      const { actor } = await securityActor(request);
      if (
        actor.id !== staff.id ||
        actor.role !== 'super_admin' ||
        !actor.sessionHash ||
        actor.raw?.accountId !== staff.id ||
        actor.raw.userId !== actor.authSubject
      )
        return json({ error: 'Sign in again to check this change.' }, 403);
      const limit = await consumeAuthenticationRateLimit(db, request, {
        scope: 'control-confirm:' + actor.id,
        limit: 5,
        windowMs: 600000,
      });
      if (!limit.allowed) return rateLimitJson(limit);
      const proof = await freshPassword(db, actor, password);
      guards.push(...liveActorGuards(db, actor, proof.hash));
    }
    await saveControl(
      db,
      staff.id,
      change,
      Date.now(),
      guards,
      typeof expectsReview === 'boolean' ? expectsReview : undefined,
      async (key) => {
        if (
          ![
            'makerRequests',
            'upgradeAssistance',
            'sellerConversion',
            'conversionPayments',
            'combinedShipping',
            'ncmWeights',
            'proofMaintenance',
            'packingPhotos',
          ].includes(key)
        )
          return null;
        const { environmentIssue } =
          await import('@/lib/control-centre/operational-setup');
        return environmentIssue(db, env as SellerProofBindings, key);
      },
    );
    return json(await controlPanel(db));
  } catch (error) {
    if (error instanceof SecurityRequestError)
      return json({ error: error.message }, error.status);
    if (error instanceof SyntaxError)
      return json({ error: 'Check the change and try again.' }, 400);
    if (error instanceof StaffAuthorizationError)
      return json({ error: error.message }, error.status);
    if (error instanceof BodyTooLargeError)
      return json({ error: error.message }, 413);
    if (error instanceof RangeError) return json({ error: error.message }, 400);
    if (error instanceof ControlConflict)
      return json({ error: error.message }, 409);
    return json(
      {
        error:
          'We could not confirm this change. Refresh and check the history before trying again.',
      },
      503,
    );
  }
}
