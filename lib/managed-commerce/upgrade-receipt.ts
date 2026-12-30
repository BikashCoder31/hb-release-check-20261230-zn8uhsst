import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { offerGuard } from '../products/offer-support';
import {
  assertSimulationAllowed,
  SIMULATED_RECORD_LABEL,
  type RuntimeEnvironment,
} from '../staging/environment';
import { getManagedMakerAuthority } from './maker-authority';
import { makerChecks, upgradeRetry } from './upgrade-assistance';
import { UpgradeConflict } from './upgrade-fees';
import type { UpgradeQuote } from './upgrade-contract';

// Older requests predate fees. Only those original snapshots can lack a quote.
export function fixedQuote(snapshot: {
  schema: number;
  quote?: UpgradeQuote;
}): UpgradeQuote {
  if (snapshot.schema === 1 && snapshot.quote === undefined)
    return {
      path: 'self',
      price: 0,
      waived: false,
      due: 0,
      revision: null,
      helperId: null,
      helperName: null,
    };
  const q = snapshot.quote;
  if (
    snapshot.schema !== 2 ||
    !q ||
    !Number.isSafeInteger(q.price) ||
    q.price < 0 ||
    typeof q.waived !== 'boolean' ||
    q.due !== (q.waived ? 0 : q.price) ||
    !(q.path === 'self'
      ? q.helperId === null
      : q.path === 'assisted' &&
        typeof q.helperId === 'string' &&
        q.helperId.length)
  )
    throw new UpgradeConflict(
      'The practice fee needs review. No payment was taken.',
    );
  return q;
}
export const paidSql = `EXISTS(SELECT 1 FROM audit_logs pay WHERE pay.action='seller.upgrade_fee.simulated'
 AND pay.subject_type='seller_route_transition' AND pay.subject_id=seller_route_transition_applications.id
 AND pay.actor_id=seller_route_transition_applications.requested_by
 AND json_extract(pay.next_json,'$.amount')=json_extract(seller_route_transition_applications.registered_terms_snapshot_json,'$.quote.due'))`;
export const readySql = `(COALESCE(json_extract(registered_terms_snapshot_json,'$.quote.due'),0)=0 OR ${paidSql})`;

type Context = {
  sellerId: string;
  actorId: string;
  now: number;
  environment: RuntimeEnvironment;
};
export async function ownerUpgradeAction(
  db: D1Database,
  ctx: Context,
  body: Record<string, unknown>,
) {
  assertSimulationAllowed(ctx.environment);
  const { actorId, sellerId, now } = ctx;
  const { action, applicationId, version } = body;
  const payment = action === 'simulate';
  if (
    (!payment && action !== 'cancel') ||
    typeof applicationId !== 'string' ||
    !Number.isSafeInteger(version) ||
    Object.keys(body).some(
      (k) =>
        ![
          'requestId',
          'action',
          'applicationId',
          'version',
          ...(payment ? ['amount'] : []),
        ].includes(k),
    )
  )
    throw new RangeError('Refresh your request before trying again.');
  const retry = await upgradeRetry(
    db,
    ctx,
    body,
    'seller_route_transition',
    applicationId,
  );
  const owned = await db
    .prepare('SELECT 1 FROM seller_profiles WHERE user_id=? AND id=?')
    .bind(actorId, sellerId)
    .first();
  if (!owned)
    throw new UpgradeConflict(
      'Only the maker who sent this request may change it.',
    );
  if (await retry.replay()) return;
  const maker = await getManagedMakerAuthority(db, actorId, now);
  if (maker.sellerId !== sellerId || maker.stage !== 'active')
    throw new UpgradeConflict('Only the active maker can update this request.');
  const row = await db
    .prepare(`SELECT version,status,reviewed_by AS reviewer,registered_terms_snapshot_json AS snapshot,${paidSql} AS paid
   FROM seller_route_transition_applications WHERE id=? AND seller_id=? AND requested_by=?`)
    .bind(applicationId, sellerId, actorId)
    .first<{
      version: number;
      status: string;
      reviewer: string | null;
      snapshot: string;
      paid: number;
    }>();
  if (
    !row ||
    row.version !== version ||
    !['submitted', 'under_review', 'changes_requested', 'scheduled'].includes(
      row.status,
    )
  )
    throw new UpgradeConflict(
      'This request changed or is closed. Refresh to check the latest result.',
    );
  let amount = 0;
  const reviewerChecks: D1PreparedStatement[] = [];
  if (payment) {
    if (row.status !== 'scheduled' || !row.reviewer)
      throw new UpgradeConflict('Wait for an approved practice request.');
    const quote = fixedQuote(JSON.parse(row.snapshot));
    amount = quote.due;
    if (
      row.reviewer === actorId ||
      row.reviewer === quote.helperId ||
      !amount ||
      amount !== body.amount ||
      row.paid
    )
      throw new UpgradeConflict(
        'Check the approved request and unpaid practice fee. No money has moved.',
      );
    const reviewer = await staffMutationGuard(
      db,
      row.reviewer,
      'seller.application.review',
      UpgradeConflict,
      'super_admin',
    );
    reviewerChecks.push(...reviewer.statements);
  }
  const status = payment ? row.status : 'cancelled';
  await retry.commit([
    ...makerChecks(db, ctx),
    ...reviewerChecks,
    ...offerGuard(
      db,
      `EXISTS(SELECT 1 FROM seller_route_transition_applications WHERE id=? AND seller_id=? AND requested_by=? AND status=? AND version=?
   ${payment ? 'AND reviewed_by=? AND HEX(registered_terms_snapshot_json)=HEX(?) AND NOT ' + paidSql : ''})`,
      [
        applicationId,
        sellerId,
        actorId,
        row.status,
        row.version,
        ...(payment ? [row.reviewer, row.snapshot] : []),
      ],
    ),
    db
      .prepare(
        `UPDATE seller_route_transition_applications SET status=?,version=version+1,updated_at=?${payment ? '' : ',effective_at=NULL'} WHERE id=? AND version=?`,
      )
      .bind(status, now, applicationId, row.version),
    db
      .prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,reason,previous_json,next_json,request_id,created_at)
   VALUES(?,?,?,'seller_route_transition',?,?,?,?,?,?)`)
      .bind(
        crypto.randomUUID(),
        actorId,
        payment
          ? 'seller.upgrade_fee.simulated'
          : 'seller_route_transition.cancelled',
        applicationId,
        payment
          ? 'Owner practised paying the approved fee. No money moved.'
          : 'Owner cancelled the practice upgrade.',
        JSON.stringify({ status: row.status, version: row.version }),
        JSON.stringify({
          status,
          amount,
          digest: retry.digest,
          simulationLabel: SIMULATED_RECORD_LABEL,
        }),
        retry.requestId,
        now,
      ),
  ]);
}
