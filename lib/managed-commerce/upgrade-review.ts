import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { offerGuard } from '../products/offer-support';
import type { RuntimeEnvironment } from '../staging/environment';
import { commandReceipt } from '../workflows/contracts';
import {
  makerOwnerPredicate,
  ManagedMakerAuthorizationError,
} from './maker-authority';
import { makerChecks } from './upgrade-assistance';
import { assessUpgrade, type UpgradeReport } from './upgrade-assessment';
import { UpgradeConflict } from './upgrade-fees';

type Context = {
  sellerId: string;
  actorId: string;
  now: number;
  environment: RuntimeEnvironment;
  staff: boolean;
};
type Event = {
  action: 'request' | 'cancel' | 'correct' | 'report' | 'confirm';
  basis: 'owner' | 'business';
  note: string;
  report: UpgradeReport;
};
type Receipt = Event & {
  ownerId: string;
  simulationLabel: string | null;
  declarationVersion: 1;
  activation: false;
};
export type UpgradeReview = {
  revision: string | null;
  open: boolean;
  simulation: boolean;
  report: UpgradeReport;
  history: (Event & { at: number })[];
};

const stale = 'The check has changed. Reload and read the latest details.';
const historySql =
  'FROM audit_logs WHERE subject_type=? AND subject_id=? ORDER BY created_at DESC,id DESC';
const eligible = `SELECT s.user_id AS ownerId FROM seller_profiles s
  JOIN seller_participation_profiles p ON p.seller_id=s.id
  WHERE s.id=? AND p.application_stage='active' AND p.participation_route='managed_maker'`;
export const independentReviewSql = (
  shop: '?' | 's.id',
) => `NOT EXISTS(SELECT 1 FROM managed_maker_application_details WHERE seller_id=${shop} AND agreement_accepted_by=?)
  AND NOT EXISTS(SELECT 1 FROM managed_live_clearances WHERE seller_id=${shop} AND owner_id=?)
  AND NOT EXISTS(SELECT 1 FROM managed_live_activation_decisions WHERE seller_id=${shop} AND owner_id=?)`;
export const independent = independentReviewSql('?');

// Separate audit streams keep a copied practice receipt out of a real assessment.
// No receipt can serve as a seller agreement, payment, activation or route change.
async function inspect(db: D1Database, ctx: Context) {
  const { sellerId, actorId, staff, now, environment } = ctx;
  const type = environment.simulationAllowed
    ? 'practice_upgrade_check'
    : 'seller_upgrade_check';
  const [control, rows] = await Promise.all([
    readControl(db, 'upgradeReview', sellerId, now),
    db
      .prepare(
        'SELECT id,created_at AS at,command_result_json AS data ' +
          historySql +
          ' LIMIT 25',
      )
      .bind(type, sellerId)
      .all<{ id: string; at: number; data: string }>(),
  ]);
  if (!control.enabled && !rows.results.length) return null;
  const profile = await db
    .prepare(eligible)
    .bind(sellerId)
    .first<{ ownerId: string }>();
  if (
    !profile ||
    staff === (profile.ownerId === actorId) ||
    !(await db
      .prepare('SELECT 1 WHERE ' + makerOwnerPredicate)
      .bind(sellerId, profile.ownerId, now)
      .first())
  )
    return null;
  const staffChecks: D1PreparedStatement[] = [];
  if (staff) {
    const authority = await staffMutationGuard(
      db,
      actorId,
      'seller.application.review',
      ManagedMakerAuthorizationError,
      'super_admin',
    );
    const ids = [sellerId, actorId, sellerId, actorId, sellerId, actorId];
    if (
      !(await db
        .prepare('SELECT 1 WHERE ' + independent)
        .bind(...ids)
        .first())
    )
      return null;
    staffChecks.push(
      ...authority.statements,
      ...offerGuard(db, independent, ids),
    );
  }
  const history: UpgradeReview['history'] = [];
  for (const { at, data } of rows.results) {
    const event = JSON.parse(data) as Receipt;
    if (
      event.ownerId !== profile.ownerId ||
      event.simulationLabel !== environment.recordLabel
    )
      break;
    const { action, basis, note, report } = event;
    history.push({ action, basis, note, report, at });
  }
  if (!history.length && (!control.enabled || staff)) return null;
  const assessment = await assessUpgrade(db, sellerId, now);
  if (!assessment || assessment.ownerId !== profile.ownerId) return null;
  const head = rows.results[0];
  const view: UpgradeReview = {
    revision: head?.id ?? null,
    history,
    report: assessment.report,
    open: control.enabled,
    simulation: environment.simulationAllowed,
  };
  return {
    view,
    ownerId: profile.ownerId,
    type,
    control,
    at: Math.max(now, (head?.at ?? 0) + 1),
    guards: () => [
      ...staffChecks,
      ...makerChecks(db, { ...ctx, actorId: profile.ownerId }),
      ...offerGuard(db, `COALESCE((SELECT id ${historySql} LIMIT 1),'')=?`, [
        type,
        sellerId,
        view.revision ?? '',
      ]),
    ],
    proof: assessment.guards,
  };
}

export async function getUpgradeReview(db: D1Database, ctx: Context) {
  return (await inspect(db, ctx))?.view ?? null;
}

export async function changeUpgradeReview(
  db: D1Database,
  ctx: Context,
  body: Record<string, unknown>,
) {
  const { actorId, sellerId, staff, environment } = ctx;
  const state = await inspect(db, ctx);
  if (!state)
    throw new ManagedMakerAuthorizationError(
      'Open an available check from your own workspace.',
    );
  const { view, ownerId, type, at } = state;
  const { action, requestId, revision } = body;
  if (
    staff
      ? !['report', 'correct', 'confirm'].includes(String(action))
      : action !== 'request' && action !== 'cancel'
  )
    throw new ManagedMakerAuthorizationError(
      'Only the right person can take this step.',
    );
  if (
    typeof action !== 'string' ||
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId) ||
    (revision !== null &&
      (typeof revision !== 'string' || revision.length !== 36))
  )
    throw new RangeError('Reload this check and try again.');
  const fields = [
    'action',
    'requestId',
    'revision',
    'fingerprint',
    ...(staff
      ? ['note', 'checked']
      : action === 'request'
        ? ['basis', 'consent']
        : []),
  ];
  if (Object.keys(body).some((key) => !fields.includes(key)))
    throw new RangeError('Use only the fields shown for this check.');
  const readReceipt = () =>
    commandReceipt(
      db,
      { now: at, actorId, expectedRevision: revision, requestId },
      {
        action: 'seller.upgrade_check.' + action,
        subjectType: type,
        subjectId: sellerId,
      },
      body,
    ).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes('already used'))
        throw new UpgradeConflict(stale);
      throw error;
    });
  const receipt = await readReceipt();
  if (receipt.replayed) return view;
  const current = view.history[0];
  if (
    view.revision !== revision ||
    (action !== 'cancel' && body.fingerprint !== view.report.fingerprint)
  )
    throw new UpgradeConflict(stale);
  const correcting = current?.action === 'correct';
  const waiting = current?.action === 'request';
  const starting = action === 'request' && !correcting;
  if (
    (starting && (!view.open || waiting)) ||
    (staff && !waiting) ||
    (action === 'cancel' && !waiting && !correcting)
  )
    throw new UpgradeConflict(stale);
  const basis = action === 'request' ? body.basis : current.basis;
  if (
    (basis !== 'owner' && basis !== 'business') ||
    (action === 'request' && body.consent !== true)
  )
    throw new RangeError('Choose your role and agree to this check yourself.');
  let note = '';
  if (staff) {
    if (
      typeof body.note !== 'string' ||
      body.note.trim().length < 8 ||
      body.note.length > 500 ||
      /[<>\p{Cc}]/u.test(body.note)
    )
      throw new RangeError(
        'Write a short note for the maker with no private numbers.',
      );
    note = body.note.trim();
    if (body.checked !== true)
      throw new RangeError('Read the current records and confirm your check.');
    if (
      action === 'confirm' &&
      (view.report.issues.length ||
        basis !== view.report.authority ||
        current.report.fingerprint !== view.report.fingerprint)
    )
      throw new UpgradeConflict(
        'Ask the maker to correct the missing or changed proof before confirming.',
      );
  }
  const event: Receipt = {
    ownerId,
    action: action as Event['action'],
    basis,
    note,
    report: view.report,
    declarationVersion: 1,
    activation: false,
    simulationLabel: environment.recordLabel,
  };
  try {
    await db.batch([
      ...state.guards(),
      ...(starting ? state.control.guards() : []),
      ...(action === 'cancel' ? [] : state.proof()),
      receipt.insert(event),
    ]);
  } catch (error) {
    const replay = await readReceipt();
    if (!replay.replayed) {
      if (/conflict|constraint|guard/i.test(String(error)))
        throw new UpgradeConflict(stale);
      throw error;
    }
  }
  return getUpgradeReview(db, ctx);
}
