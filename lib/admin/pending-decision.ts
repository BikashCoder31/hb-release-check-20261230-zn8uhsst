import type { StaffRole } from '../auth/staff';

// Callers check the current permission and bind the original preparer at commit.
// Only a Super Admin may decide work they prepared. Team size has no bearing.
export const missingPreparerMessage =
  'Check who prepared this request before deciding.';

export function pendingDecisionBlock(
  role: StaffRole,
  actorId: string,
  preparedBy: string | null | undefined,
) {
  if (!preparedBy?.trim()) return missingPreparerMessage;
  return role !== 'super_admin' && actorId === preparedBy
    ? 'You prepared this request. Ask a Super Admin to check it.'
    : null;
}

export function requirePendingDecision(
  role: StaffRole,
  actorId: string,
  preparedBy: string | null,
  Conflict: new (message: string) => Error,
) {
  const reason = pendingDecisionBlock(role, actorId, preparedBy);
  if (reason) throw new Conflict(reason);
}
