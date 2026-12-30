// Navigation checks only for a record. The security store authenticates it
// before deciding whether the current session can access the account.
export const SECURITY_PREFIX = 'auth-private:';
export const accountSecurityKey = (userId: string) =>
  `${SECURITY_PREFIX}account:${encodeURIComponent(userId)}`;
