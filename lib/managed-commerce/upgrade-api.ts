import { env } from 'cloudflare:workers';
import { StaffAuthorizationError } from '../auth/staff';
import { CustomerAuthorizationError } from '../auth/customer';
import { requireDatabase } from '../db/d1';
import { BodyTooLargeError } from '../http/bounded-body';
import { isTrustedMutationRequest } from '../http/request-security';
import { readBoundedJsonObject } from '../http/form-json-body';
import type { RuntimeEnvironment } from '../staging/environment';
import { conversionRuntime, upgradeEnvironment } from './upgrade-environment';
import { ManagedMakerAuthorizationError } from './maker-authority';
import { UpgradeConflict } from './upgrade-fees';

const reply = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
type Call = {
  db: D1Database;
  environment: RuntimeEnvironment;
  intendedActorId: string;
  body: Record<string, unknown>;
};
export async function practiceMutation(
  request: Request,
  run: (input: Call) => Promise<unknown>,
) {
  return upgradeMutation(request, run, 'practice');
}

export async function upgradeMutation(
  request: Request,
  run: (input: Call) => Promise<unknown>,
  mode: 'practice' | 'assessment' | 'conversion' | 'evidence',
) {
  if (!isTrustedMutationRequest(request))
    return reply({ error: 'Open your workspace to make changes.' }, 403);
  const intendedActorId = request.headers.get('x-hastabazaar-actor');
  if (!intendedActorId) return reply({ error: 'Reopen your workspace.' }, 400);
  try {
    const environment = upgradeEnvironment();
    if (
      (mode === 'conversion' || mode === 'evidence') &&
      !conversionRuntime(environment)
    )
      return reply(
        { error: 'Registered shop changes are unavailable in this workspace.' },
        403,
      );
    if (mode === 'practice' && !environment.simulationAllowed)
      return reply(
        { error: 'This tool works only in a practice workspace.' },
        403,
      );
    const db = requireDatabase(env as { DB?: D1Database });
    const result = await run({
      db,
      environment,
      intendedActorId,
      body: mode === 'evidence' ? {} : await readBoundedJsonObject(request),
    });
    return reply({
      ok: true,
      simulation: environment.simulationAllowed,
      result,
    });
  } catch (error) {
    if (
      error instanceof StaffAuthorizationError ||
      error instanceof CustomerAuthorizationError ||
      error instanceof ManagedMakerAuthorizationError
    )
      return reply({ error: error.message }, error.status);
    if (error instanceof BodyTooLargeError)
      return reply({ error: error.message }, 413);
    if (error instanceof UpgradeConflict)
      return reply({ error: error.message }, 409);
    if (error instanceof RangeError)
      return reply({ error: error.message }, 400);
    if (error instanceof SyntaxError)
      return reply({ error: 'Check the form and try again.' }, 400);
    return reply(
      { error: 'Refresh and check your changes before trying again.' },
      503,
    );
  }
}
