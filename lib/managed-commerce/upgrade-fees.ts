import { digestFormRequest } from '../forms/client-submission';
import { conversionLedgerReady } from './conversion-payment';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { offerGuard } from '../products/offer-support';
import {
  assertSimulationAllowed,
  SIMULATED_RECORD_LABEL,
  type RuntimeEnvironment,
} from '../staging/environment';

export class UpgradeConflict extends Error {}
export type Fees = { self: number; assisted: number; waivedShops: string[] };
export type UpgradeFeePolicy = {
  revision: string | null;
  fees: Fees;
  planned: null | { at: number; fees: Fees };
};
export type UpgradeFeePanel = {
  ledgerReady?: boolean;
  policy: UpgradeFeePolicy;
  makers: { id: string; name: string; open: number }[];
  history: {
    actor: string;
    at: number;
    reason: string;
    before: UpgradeFeePolicy;
    after: UpgradeFeePolicy;
  }[];
};
const feeKey = (native: boolean) =>
  native ? 'native:registered-seller-fees' : 'practice:registered-seller-fees';
const action = 'seller.upgrade_fees.changed';
const stale =
  'Fees changed. Refresh and check the latest amounts before saving.';
function fees(value: unknown): Fees {
  const input = value as Fees;
  if (
    !input ||
    Object.keys(input).some(
      (k) => !['self', 'assisted', 'waivedShops'].includes(k),
    ) ||
    ![input.self, input.assisted].every(
      (amount) => Number.isSafeInteger(amount) && amount >= 0,
    ) ||
    !Array.isArray(input.waivedShops) ||
    new Set(input.waivedShops).size !== input.waivedShops.length ||
    input.waivedShops.some(
      (id) => typeof id !== 'string' || !id.trim() || id.length > 191,
    )
  )
    throw new RangeError('Check both amounts and use each shop only once.');
  return {
    self: input.self,
    assisted: input.assisted,
    waivedShops: input.waivedShops.toSorted(),
  };
}
export async function readUpgradeFees(
  db: D1Database,
  now: number,
  native = false,
) {
  const key = feeKey(native);
  const row = await db
    .prepare('SELECT value FROM marketplace_settings WHERE `key`=?')
    .bind(key)
    .first<{ value: string }>();
  const saved: UpgradeFeePolicy = row
    ? JSON.parse(row.value)
    : {
        revision: null,
        fees: { self: 0, assisted: 0, waivedShops: [] },
        planned: null,
      };
  if (
    row &&
    (!saved ||
      typeof saved.revision !== 'string' ||
      !saved.revision ||
      (saved.planned !== null && !Number.isSafeInteger(saved.planned?.at)))
  )
    throw new UpgradeConflict('These fees need a Super Admin check.');
  const planned = saved.planned
    ? { at: saved.planned.at, fees: fees(saved.planned.fees) }
    : null;
  const due = planned && planned.at <= now;
  const policy: UpgradeFeePolicy = {
    revision: saved.revision,
    fees: due ? planned.fees : fees(saved.fees),
    planned: due ? null : planned,
  };
  function guards() {
    const checks = offerGuard(
      db,
      row
        ? 'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))'
        : 'NOT EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=?)',
      row ? [key, row.value] : [key],
    );
    if (planned)
      checks.push(
        ...offerGuard(db, checkoutCommitClock(db) + (due ? ' >= ?' : ' < ?'), [
          planned.at,
        ]),
      );
    return checks;
  }
  return { policy, guards, raw: row?.value };
}
const activeMakers = `FROM seller_profiles s JOIN seller_participation_profiles p ON p.seller_id=s.id
 WHERE p.participation_route='managed_maker' AND p.application_stage='active'`;
export async function upgradeFeePanel(
  db: D1Database,
  now = Date.now(),
  native = false,
): Promise<UpgradeFeePanel> {
  const key = feeKey(native);
  const open = native
    ? "COALESCE((SELECT CASE WHEN a.action IN ('seller.conversion.submit','seller.conversion.correct','seller.conversion.schedule','seller.conversion.fee_hold') THEN 1 ELSE 0 END FROM audit_logs a WHERE a.subject_type='seller_conversion' AND a.subject_id=s.id ORDER BY a.created_at DESC,a.id DESC LIMIT 1),0)"
    : "EXISTS(SELECT 1 FROM seller_route_transition_applications t WHERE t.seller_id=s.id AND t.status IN ('submitted','under_review','changes_requested','scheduled'))";
  const [{ policy }, makers, history] = await Promise.all([
    readUpgradeFees(db, now, native),
    db
      .prepare(
        `SELECT s.id,s.trading_name AS name,${open} AS open ${activeMakers} ORDER BY s.trading_name,s.id`,
      )
      .all<UpgradeFeePanel['makers'][number]>(),
    db
      .prepare(`SELECT a.created_at AS at,a.reason,a.previous_json AS oldPolicy,a.next_json AS newPolicy,u.display_name AS actor
    FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE a.action=? AND a.subject_id=? ORDER BY a.created_at DESC,a.id DESC LIMIT 40`)
      .bind(action, key)
      .all<{
        at: number;
        reason: string;
        oldPolicy: string;
        newPolicy: string;
        actor: string | null;
      }>(),
  ]);
  return {
    policy,
    ledgerReady: native && (await conversionLedgerReady(db)),
    makers: makers.results,
    history: history.results.map(
      ({ at, reason, oldPolicy, newPolicy, actor }) => ({
        at,
        reason,
        actor: actor ?? 'Former staff member',
        before: JSON.parse(oldPolicy),
        after: JSON.parse(newPolicy),
      }),
    ),
  };
}
export async function saveUpgradeFees(
  db: D1Database,
  actorId: string,
  environment: RuntimeEnvironment,
  body: Record<string, unknown>,
  now = Date.now(),
) {
  assertSimulationAllowed(environment);
  return storeFees(db, actorId, body, now, false);
}
export async function saveConversionFees(
  db: D1Database,
  actorId: string,
  environment: RuntimeEnvironment,
  body: Record<string, unknown>,
  now = Date.now(),
) {
  if (
    environment.kind !== 'production' ||
    environment.simulationAllowed ||
    environment.recordLabel !== null
  )
    throw new UpgradeConflict('Use a registered seller workspace.');
  return storeFees(db, actorId, body, now, true);
}
async function storeFees(
  db: D1Database,
  actorId: string,
  body: Record<string, unknown>,
  now: number,
  native: boolean,
) {
  const key = feeKey(native);
  const staff = await staffMutationGuard(
    db,
    actorId,
    'business_settings.manage',
    UpgradeConflict,
    'super_admin',
  );
  const { revision, currentStart, starts, reason, requestId } = body;
  if (
    Object.keys(body).some(
      (k) =>
        ![
          'fees',
          'revision',
          'currentStart',
          'starts',
          'reason',
          'requestId',
        ].includes(k),
    ) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 300 ||
    /[\p{Cc}<>]/u.test(reason)
  )
    throw new RangeError('Add a short reason for this change.');
  if (
    requestId !== undefined &&
    (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(requestId))
  )
    throw new RangeError('Reopen the fee editor.');
  const next = fees(body.fees);
  // Keep the existing before/after audit row as the retry receipt. The
  // original request cannot replace a newer decision, even after its due date.
  const commandKey = requestId
    ? await digestFormRequest([actorId, requestId])
    : null;
  const digest = commandKey
    ? await digestFormRequest([
        actorId,
        action,
        key,
        revision,
        currentStart,
        starts,
        next,
        reason,
      ])
    : null;
  async function replay() {
    if (!commandKey) return false;
    const saved = await db
      .prepare(
        'SELECT command_digest AS digest FROM audit_logs WHERE command_key=?',
      )
      .bind(commandKey)
      .first<{ digest: string }>();
    if (!saved) return false;
    if (saved.digest !== digest) throw new UpgradeConflict(stale);
    return true;
  }
  if (await replay()) return;
  if (
    starts !== null &&
    (typeof starts !== 'number' ||
      !Number.isSafeInteger(starts) ||
      starts <= now ||
      starts > now + 366 * 86400000)
  )
    throw new RangeError('Choose a future time in the next year.');
  const prior = await readUpgradeFees(db, now, native);
  const before = prior.policy;
  if (
    revision !== before.revision ||
    currentStart !== (before.planned?.at ?? null)
  )
    throw new UpgradeConflict(stale);
  const after: UpgradeFeePolicy = {
    revision: crypto.randomUUID(),
    fees: starts === null ? next : before.fees,
    planned: starts === null ? null : { at: starts, fees: next },
  };
  if (
    JSON.stringify([before.fees, before.planned]) ===
    JSON.stringify([after.fees, after.planned])
  )
    throw new RangeError('Choose a change before saving.');
  const guards = [...staff.statements, ...prior.guards()];
  if (starts !== null)
    guards.push(...offerGuard(db, checkoutCommitClock(db) + ' < ?', [starts]));
  for (let i = 0; i < next.waivedShops.length; i += 50) {
    const ids = next.waivedShops.slice(i, i + 50);
    const query = `SELECT s.id ${activeMakers} AND s.id IN (${ids.map(() => '?').join(',')})`;
    const shops = (
      await db
        .prepare(query)
        .bind(...ids)
        .all<{ id: string }>()
    ).results;
    if (ids.some((id) => !shops.some((s) => s.id === id)))
      throw new RangeError(
        'A chosen shop is no longer an active maker. Refresh and select again.',
      );
    guards.push(
      ...offerGuard(db, `(SELECT COUNT(*) FROM (${query}) AS eligible)=?`, [
        ...ids,
        ids.length,
      ]),
    );
  }
  const raw = JSON.stringify(after);
  try {
    await db.batch([
      ...guards,
      prior.raw
        ? db
            .prepare(
              'UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=? AND HEX(value)=HEX(?)',
            )
            .bind(raw, actorId, now, key, prior.raw)
        : db
            .prepare(
              'INSERT INTO marketplace_settings (`key`,value,updated_by,updated_at) VALUES(?,?,?,?)',
            )
            .bind(key, raw, actorId, now),
      ...offerGuard(
        db,
        'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))',
        [key, raw],
      ),
      db
        .prepare(`INSERT INTO audit_logs(id,actor_id,action,subject_type,subject_id,reason,previous_json,next_json,created_at,request_id,command_key,command_digest,command_result_json)
       VALUES(?,?,?,'upgrade_fees',?,?,?,?,?,?,?,?,?)`)
        .bind(
          crypto.randomUUID(),
          actorId,
          action,
          key,
          reason.trim(),
          JSON.stringify(before),
          JSON.stringify({
            ...after,
            simulationLabel: native ? null : SIMULATED_RECORD_LABEL,
          }),
          now,
          requestId ?? null,
          commandKey,
          digest,
          commandKey ? JSON.stringify({ revision: after.revision }) : null,
        ),
    ]);
  } catch (error) {
    if (await replay()) return;
    if (/constraint|guard|duplicate entry/i.test(String(error)))
      throw new UpgradeConflict(stale);
    throw error;
  }
}
