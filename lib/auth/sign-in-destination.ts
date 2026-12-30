import { safeRelativeReturnPath } from '../http/safe-return';
import { accountSecurityKey } from '../security/account-key';

export const SESSION_EXPIRED_MESSAGE = 'Your session expired. Sign in again.';

// Legacy Account sign-in links mean "open my workspace". Specific shopping
// pages remain available to sellers and staff through explicit return paths.
export function safeSignInReturnPath(value?: string): string {
  if (!value) return '/auth/continue';
  const safe = safeRelativeReturnPath(value);
  const path = new URL(safe, 'https://app.local').pathname.replace(/\/+$/, '');
  if (
    (safe === '/' && value !== '/') ||
    path === '/account' ||
    path === '/login' ||
    path === '/register' ||
    path === '/login/code' ||
    path.startsWith('/api/auth/') ||
    path === '/forgot-password' ||
    path === '/forgot-password/reset'
  ) {
    return '/auth/continue';
  }
  return safe;
}

export function sessionExpiredSignInPath(destination: string): string {
  const returnTo = safeSignInReturnPath(destination);
  return `/login?return_to=${encodeURIComponent(returnTo)}&error=session_expired`;
}

export async function defaultSignInDestination(
  hasStaffAccess: () => Promise<boolean>,
  hasApprovedSellerAccess: () => Promise<boolean>,
): Promise<string> {
  if (await hasStaffAccess()) return '/admin';
  if (await hasApprovedSellerAccess()) return '/seller';
  return '/account';
}
/** Navigation only. The security workspace checks the signed-in actor independently. */
export const securityWorkspaceRolesSql = "role IN ('seller','admin','super_admin')";

export async function hasSecurityWorkspaceRole(database: D1Database, userId: string) {
  return Boolean(await database
    .prepare(`SELECT 1 FROM user_roles WHERE user_id=? AND ${securityWorkspaceRolesSql} LIMIT 1`)
    .bind(userId)
    .first());
}

/** Keep normal customer redirects unless this account has started setup.
 * The actual session check always reads the authenticated manifest. */
export async function needsSecurityContinuation(database: D1Database, userId: string) {
  return await hasSecurityWorkspaceRole(database, userId) || Boolean(await database
    .prepare('SELECT 1 FROM marketplace_settings WHERE `key`=?')
    .bind(accountSecurityKey(userId))
    .first());
}

/** A completed mailbox sign-in still needs the account's enrolled second factor. */
export async function securitySignInDestination(
  database: D1Database,
  userId: string,
  destination: string,
): Promise<string> {
  const returnTo = safeSignInReturnPath(destination);
  if (returnTo === '/auth/continue') return returnTo;
  const protectedAccount = await needsSecurityContinuation(database, userId);
  return protectedAccount
    ? `/auth/continue?return_to=${encodeURIComponent(returnTo)}`
    : returnTo;
}
