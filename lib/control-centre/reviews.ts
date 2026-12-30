import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { offerGuard } from '../products/offer-support';
import {
  requiresIndependentReview,
  protectedControls,
  needsConfirmation,
  parseRule,
  type Feature,
  type ControlProposal,
  type Setting,
  type Panel,
} from './features';

export class ControlConflict extends Error {}
const stale =
  'This review has ended or changed. Refresh to see the latest choice.';
const reviewerCount =
  "(SELECT COUNT(DISTINCT u.id) FROM users u JOIN user_roles r ON u.id=r.user_id WHERE u.status='active' AND r.role='super_admin')";
const reviewKey = (key: Feature) => 'control-review:' + key;
const reviewLifetime = 24 * 60 * 60 * 1000;
type Stored = ControlProposal & {
  closed?: 'approved' | 'withdrawn' | 'declined';
};
type RecordRow = {
  name: string;
  value: string;
  author: string;
  displayName: string | null;
};

function decode(key: Feature, row: RecordRow): Stored {
  const record = JSON.parse(row.value) as Stored;
  if (
    !record.id ||
    record.change.key !== key ||
    !protectedControls.includes(key) ||
    !Number.isSafeInteger(record.submitted) ||
    record.expires !== record.submitted + reviewLifetime ||
    (!record.closed && record.actor !== row.author) ||
    !needsConfirmation(
      key,
      parseRule(key, record.change.rule),
      record.change.starts,
    )
  )
    throw new ControlConflict(stale);
  return record;
}
function live(p: Stored, before: Setting, now: number) {
  return (
    !p.closed &&
    p.expires > now &&
    (p.change.starts === null || p.change.starts > now) &&
    before.revision === p.change.revision &&
    (before.planned?.at ?? null) === p.change.currentStart
  );
}
async function multiple(db: D1Database) {
  const row = await db
    .prepare('SELECT ' + reviewerCount + ' AS total')
    .first<{ total: number }>();
  if (!row || Number(row.total) < 1)
    throw new ControlConflict('Refresh to check the current team.');
  return Number(row.total) > 1;
}
const query =
  'SELECT m.`key` AS name,m.value,m.updated_by AS author,u.display_name AS displayName FROM marketplace_settings m LEFT JOIN users u ON m.updated_by=u.id WHERE m.`key`';
export async function reviewsForPanel(
  db: D1Database,
  settings: Panel['settings'],
  now: number,
) {
  const [secondReviewer, rows] = await Promise.all([
    multiple(db),
    db
      .prepare(
        query + ' IN (' + protectedControls.map(() => '?').join(',') + ')',
      )
      .bind(...protectedControls.map(reviewKey))
      .all<RecordRow>(),
  ]);
  const requests: Panel['requests'] = [];
  for (const row of rows.results) {
    const key = protectedControls.find((item) => reviewKey(item) === row.name);
    if (!key) continue;
    const p = decode(key, row);
    if (live(p, settings[key], now))
      requests.push({
        ...p,
        displayName: row.displayName ?? 'Former staff member',
      });
  }
  return { secondReviewer, requests };
}
export type Decision = {
  key: Feature;
  decision: 'approve' | 'decline' | 'withdraw';
  id: string;
  reason: string;
};
async function current(db: D1Database, key: Feature) {
  const row = await db
    .prepare(query + '=?')
    .bind(reviewKey(key))
    .first<RecordRow>();
  return row ? { raw: row.value, item: decode(key, row) } : null;
}
function statements(
  db: D1Database,
  actor: string,
  now: number,
  prior: string | null,
  record: Stored,
  reason: string,
) {
  const key = record.change.key,
    name = reviewKey(key),
    raw = JSON.stringify(record);
  const write =
    prior === null
      ? db
          .prepare(
            'INSERT INTO marketplace_settings (`key`,value,updated_by,updated_at) VALUES (?,?,?,?)',
          )
          .bind(name, raw, actor, now)
      : db
          .prepare(
            'UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=? AND HEX(value)=HEX(?)',
          )
          .bind(raw, actor, now, name, prior);
  return [
    ...offerGuard(db, checkoutCommitClock(db) + ' < ?', [
      Math.min(
        record.expires,
        record.change.starts ?? record.expires,
        record.change.currentStart ?? record.expires,
      ),
    ]),
    ...(prior === null
      ? []
      : offerGuard(
          db,
          'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))',
          [name, prior],
        )),
    write,
    ...offerGuard(
      db,
      'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))',
      [name, raw],
    ),
    db
      .prepare(
        "INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,reason,previous_json,next_json,created_at) VALUES (?,?,?,'feature_review',?,?,?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        actor,
        'control.' + (record.closed ?? 'requested'),
        key,
        reason,
        prior,
        raw,
        now,
      ),
  ];
}
export async function planReview(
  db: D1Database,
  actor: string,
  now: number,
  change: ControlProposal['change'],
  before: Setting,
) {
  const two = await multiple(db);
  const guards = offerGuard(db, reviewerCount + (two ? ' > 1' : ' = 1'), []);
  const previous = await current(db, change.key);
  if (previous && live(previous.item, before, now))
    throw new ControlConflict(
      'There is an open request for this feature. Check Approvals first.',
    );
  if (!two && requiresIndependentReview(change.key, change.rule, change.starts))
    throw new ControlConflict(
      'Ask a second Super Admin to review this change. Check Team access before trying again.',
    );
  if (!two) return { hold: false, statements: guards };
  const record: ControlProposal = {
    id: crypto.randomUUID(),
    actor,
    submitted: now,
    expires: now + reviewLifetime,
    change,
  };
  return {
    hold: true,
    statements: [
      ...guards,
      ...statements(
        db,
        actor,
        now,
        previous?.raw ?? null,
        record,
        change.reason,
      ),
    ],
  };
}
export async function resolveReview(
  db: D1Database,
  actor: string,
  now: number,
  decision: Decision,
  before: Setting,
) {
  if (
    !protectedControls.includes(decision.key) ||
    !['approve', 'decline', 'withdraw'].includes(decision.decision) ||
    Object.keys(decision).some(
      (k) => !['key', 'decision', 'id', 'reason'].includes(k),
    )
  )
    throw new RangeError('Choose a review decision.');
  const prior = await current(db, decision.key);
  if (!prior || prior.item.id !== decision.id || !live(prior.item, before, now))
    throw new ControlConflict(stale);
  const mine = prior.item.actor === actor;
  if (mine !== (decision.decision === 'withdraw'))
    throw new ControlConflict(
      'Only the sender can withdraw. Another Super Admin must review the request.',
    );
  const closed =
    decision.decision === 'approve'
      ? 'approved'
      : decision.decision === 'withdraw'
        ? 'withdrawn'
        : 'declined';
  const author =
    closed === 'approved'
      ? await staffMutationGuard(
          db,
          prior.item.actor,
          'business_settings.manage',
          ControlConflict,
          'super_admin',
        )
      : null;
  return {
    change: prior.item.change,
    // Only the stored, still valid request can identify the sender.
    request: {
      id: prior.item.id,
      actor: prior.item.actor,
      at: prior.item.submitted,
      reason: prior.item.change.reason,
    },
    approve: closed === 'approved',
    statements: [
      ...(author?.statements ?? []),
      ...statements(
        db,
        actor,
        now,
        prior.raw,
        { ...prior.item, closed },
        decision.reason.trim(),
      ),
    ],
  };
}
