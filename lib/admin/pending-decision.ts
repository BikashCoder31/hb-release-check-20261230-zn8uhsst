// Approval is a separate decision, even when the preparer is the last
// active Super Admin. The source write also binds the original preparer.
export const independentDecisionMessage =
  'You prepared this request. Ask another Super Admin to check it. If no one else is available, check Team access.';

export function pendingDecisionBlock(
  _db: D1Database,
  actorId: string,
  preparedBy: string | null | undefined,
) {
  return actorId === preparedBy ? independentDecisionMessage : null;
}

export function requireIndependentDecision(
  actorId: string,
  preparedBy: string | null,
  Conflict: new (message: string) => Error,
) {
  if (!preparedBy)
    throw new Conflict('Check who prepared this request before deciding.');
  if (actorId === preparedBy) throw new Conflict(independentDecisionMessage);
}
