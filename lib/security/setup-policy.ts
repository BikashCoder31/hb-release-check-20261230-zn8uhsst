import { readControl, showControl } from '../control-centre/access';
import type { AccountSecurity } from './model';
import { SecurityRequestError, type SecurityActor } from './request';
import type { SecurityStore } from './store';

function optionalSetup(
  actor: SecurityActor,
  status?: AccountSecurity['status'],
) {
  return (
    status === 'disabled' ||
    (actor.role !== 'super_admin' && (!status || status === 'pending'))
  );
}

const paused =
  'New two-step sign-ins are on hold. You can still sign in as usual. Try setup again later.';
const verifyEmail =
  'Verify your email before adding an app. This helps keep your sign-in and backup codes yours.';
const ownerSetup =
  'Account security is not ready yet. Ask support for help, then try again.';

function prerequisite(
  actor: SecurityActor,
  manifestReady: boolean,
  keyConfigured: boolean,
) {
  if (!keyConfigured || (actor.role === 'customer' && !manifestReady))
    return { reason: ownerSetup };
  if (actor.role === 'customer' && !actor.raw?.mailboxVerified)
    return { reason: verifyEmail, verifyEmail: true };
  return null;
}

export async function setupBlock(
  db: D1Database,
  actor: SecurityActor,
  status: AccountSecurity['status'] | undefined,
  initialized: boolean,
  keyConfigured: boolean,
) {
  if (!optionalSetup(actor, status)) return null;
  if (!(await showControl(db, 'twoStepSetup'))) return { reason: paused };
  return prerequisite(actor, initialized, keyConfigured);
}

/** A switch never governs sign-in, a required first setup or a replacement.
 * Recheck the same decision at setup, code confirmation and activation. */
export async function authorizeSetup(
  store: SecurityStore,
  actor: SecurityActor,
) {
  const manifest = await store.readManifest();
  const account = manifest?.value.userIds.includes(actor.id)
    ? await store.readAccount(actor.id)
    : null;
  const status = account?.value.status ?? 'pending';
  if (!optionalSetup(actor, status)) return { status, guards: () => [] };
  const control = await readControl(store.database, 'twoStepSetup');
  if (!control.enabled)
    throw new SecurityRequestError(paused, 409, 'SETUP_BLOCKED');
  const block = prerequisite(actor, Boolean(manifest), true);
  if (block)
    throw new SecurityRequestError(
      block.reason,
      409,
      block.verifyEmail ? 'VERIFY_EMAIL' : 'SETUP_BLOCKED',
    );
  function guards() {
    const statements = control.guards();
    if (actor.role === 'customer') {
      const id = crypto.randomUUID();
      statements.push(
        store.database
          .prepare(`INSERT INTO operation_transaction_guards(id,valid)
          SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM account_email_verifications
            WHERE user_id=? AND email=lower(?)) THEN 1 ELSE 0 END`)
          .bind(id, actor.id, actor.email),
        store.database
          .prepare('DELETE FROM operation_transaction_guards WHERE id=?')
          .bind(id),
      );
    }
    return statements;
  }
  return { status, guards };
}
