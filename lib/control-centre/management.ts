import { speedReport } from '../performance/metrics';
import { activeStepCategories } from './packing';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { offerGuard } from '../products/offer-support';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl, storageKey, unpack } from './access';
import { missingSetup } from './operational-status';
import {
  needsConfirmation,
  currentSetting,
  featureKeys,
  isFeature,
  parseRule,
  type Feature,
  type Change,
  type Panel,
  type Setting,
} from './features';

import {
  ControlConflict,
  reviewsForPanel,
  planReview,
  resolveReview,
  type Decision,
} from './reviews';
export { ControlConflict };
const conflict =
  'This setting changed. Refresh the page and check the latest choice.';
const changeAction = 'control.changed';

export async function controlPanel(
  db: D1Database,
  now = Date.now(),
): Promise<Panel> {
  const keys = featureKeys.map(storageKey);
  const [settings, changes, shops, packing, volume, proofActivity] =
    await Promise.all([
      db
        .prepare(
          'SELECT `key` AS name,value FROM marketplace_settings WHERE `key` IN (' +
            keys.map(() => '?').join(',') +
            ')',
        )
        .bind(...keys)
        .all<{ name: string; value: string }>(),
      db
        .prepare(`SELECT a.subject_id AS feature, a.created_at AS at, u.display_name AS actor,
       a.reason, a.previous_json AS previous, a.next_json AS updated
       FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id
       WHERE a.action=? AND a.subject_type='feature' ORDER BY a.created_at DESC, a.id DESC LIMIT 80`)
        .bind(changeAction)
        .all<{
          feature: string;
          at: number;
          actor: string | null;
          reason: string;
          previous: string;
          updated: string;
        }>(),
      db
        .prepare(
          'SELECT id, trading_name AS name FROM seller_profiles ORDER BY trading_name,id',
        )
        .all<{ id: string; name: string }>(),
      db
        .prepare(
          "SELECT seller_id AS shop, COUNT(DISTINCT order_id) AS total FROM order_items WHERE fulfillment_status='packing' GROUP BY seller_id",
        )
        .all<{ shop: string; total: number }>(),
      db
        .prepare(`SELECT
      (SELECT COUNT(*) FROM orders WHERE status IN ('placed','confirmed','packing','ready_for_pickup','dispatched')) AS openOrders,
      (SELECT COUNT(*) FROM product_reviews) AS reviews,
      (SELECT COUNT(DISTINCT u.id) FROM users u JOIN user_roles r ON r.user_id=u.id
        WHERE u.status='active' AND r.role IN ('admin','super_admin')) AS staff`)
        .first<Panel['volume']>(),
      db
        .prepare(
          "SELECT COUNT(*) AS total FROM audit_logs WHERE action='seller_document.viewed' AND created_at>=? AND created_at<=?",
        )
        .bind(now - 7 * 86400000, now)
        .first<{ total: number }>(),
    ]);
  const values = new Map(settings.results.map((row) => [row.name, row.value]));
  const current = {} as Panel['settings'];
  for (const key of featureKeys)
    current[key] = currentSetting(
      unpack(key, values.get(storageKey(key)) ?? null),
      now,
    );
  // Match by revision, even if a replacement has the same start time or
  // the two audit entries were written in the same millisecond.
  const cancelled = new Set<string>();
  const history: (Change & { revision: string | null })[] = [];
  // Approval details belong to the exact audit entry, never to the live rule.
  // Older changes have no joined request. Keep those as originally recorded.
  const senders = new Set<string>();
  for (const row of changes.results) {
    if (!isFeature(row.feature)) continue;
    // The original defaults have no persisted revision.
    const previous = JSON.parse(row.previous) as Setting;
    const before = parseRule(row.feature, previous.rule);
    const replaced = previous.planned
      ? unpack(row.feature, row.previous).planned
      : null;
    if (replaced && previous.revision) cancelled.add(previous.revision);
    const after = unpack(row.feature, row.updated);
    const { request } = JSON.parse(row.updated) as Pick<Change, 'request'>;
    if (request) senders.add(request.actor);
    history.push({
      key: row.feature,
      ...(request && { request }),
      revision: after.revision,
      ...(replaced && { replaced }),
      at: row.at,
      actor: row.actor ?? 'Former staff member',
      reason: row.reason,
      before,
      after: after.planned?.rule ?? after.rule,
      starts: after.planned?.at ?? null,
    });
  }
  if (senders.size) {
    const names = await db
      .prepare(
        'SELECT id, display_name AS name FROM users WHERE id IN (' +
          [...senders].map(() => '?').join(',') + ')',
      )
      .bind(...senders)
      .all<{ id: string; name: string }>();
    const people = new Map(names.results.map((row) => [row.id, row.name]));
    for (const entry of history) {
      const request = entry.request;
      if (request)
        entry.request = {
          actor: people.get(request.actor) ?? 'Former staff member',
          at: request.at,
          reason: request.reason,
        };
    }
  }
  if (!volume) throw new Error('Could not check the current workload.');
  const counts = new Map(
    packing.results.map((item) => [item.shop, Number(item.total)]),
  );
  const profiles = shops.results.map((shop) => ({
    ...shop,
    packing: counts.get(shop.id) ?? 0,
  }));
  return {
    ...(current.websitePerformance.rule.mode==='on' && current.websitePerformance.rule.speed?.monitor
      ? {speedReport:speedReport(db,current.websitePerformance.rule.speed,now)}:{}),
    proofAccesses: Number(proofActivity?.total ?? 0),
    settings: current,
    history: history.map(({ revision, ...entry }) =>
      revision && cancelled.has(revision)
        ? { ...entry, cancelled: true }
        : entry,
    ),
    shops: profiles,
    volume,
    now,
    ...(await reviewsForPanel(db, current, now)),
  };
}

export async function saveControl(
  db: D1Database,
  actor: string,
  body: Record<string, unknown>,
  now = Date.now(),
  identityGuards: D1PreparedStatement[] = [],
  expectsReview?: boolean,
  environmentIssue?: (key: Feature) => Promise<string | null>,
) {
  const authority = await staffMutationGuard(
    db,
    actor,
    'business_settings.manage',
    ControlConflict,
    'super_admin',
  );
  if (!isFeature(body.key)) throw new RangeError('Choose a feature.');
  const key = body.key;
  const { reason } = body;
  if (
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 300 ||
    /[\p{Cc}]/u.test(reason)
  )
    throw new RangeError('Give a short reason for this change.');
  const prior = await readControl(db, key, null, now);
  const before = prior.setting;
  const decision = Object.hasOwn(body, 'decision')
    ? await resolveReview(db, actor, now, body as Decision, before)
    : null;
  const guards = [
    ...authority.statements,
    ...identityGuards,
    ...prior.guards(),
  ];
  if (decision && !decision.approve) {
    await commitControl(db, [...guards, ...decision.statements]);
    return;
  }
  const input = decision?.change ?? body;
  const { revision, starts, currentStart } = input;
  if (
    !isFeature(key) ||
    Object.keys(input).some(
      (k) =>
        ![
          'key',
          'rule',
          'revision',
          'reason',
          'starts',
          'currentStart',
        ].includes(k),
    )
  )
    throw new RangeError('Choose a feature in the Control Centre.');
  if (
    starts !== null &&
    (typeof starts !== 'number' ||
      !Number.isSafeInteger(starts) ||
      starts <= now ||
      starts > now + 366 * 86400000)
  )
    throw new RangeError('Choose a future time within the next year.');
  const rule = parseRule(key, input.rule);
  if (environmentIssue && ['selected', 'on'].includes(rule.mode)) {
    const message = await environmentIssue(key);
    if (message) throw new ControlConflict(message);
  }
  if (rule.mode === 'on' || rule.mode === 'selected') {
    if (key === 'warehouseCustody') {
      const { locations } = await import('../orders/parcel-custody');
      const directory = await locations(db).catch(() => null);
      if (!directory?.openBins) throw new ControlConflict(missingSetup[key]);
      guards.push(...directory.guard());
    }
    if (key === 'parcelHandover') {
      const { packedWeightSchemaAvailable } =
        await import('../shipping/packed-weight-storage');
      if (!(await packedWeightSchemaAvailable(db).catch(() => false)))
        throw new ControlConflict(missingSetup[key]);
    }
    if (key === 'seasonalGifts') {
      const { hasDiscoveryStorage } = await import('../catalog/gift-seasons');
      if (!(await hasDiscoveryStorage(db).catch(() => false)))
        throw new ControlConflict(missingSetup[key]);
    }
  }
  if (key === 'deliverySubsidy' && ['selected', 'on'].includes(rule.mode)) {
    const { readDeliveryFunding } =
      await import('../checkout/delivery-funding');
    const fund = await readDeliveryFunding(db).catch(() => null);
    if (
      !fund ||
      rule.deliveryBudgetRs! * 100 < fund.spentPaisa + rule.deliveryCapRs! * 100
    )
      throw new ControlConflict(
        'Check earlier delivery discounts and leave enough in the budget for one full discount.',
      );
    guards.push(...fund.guards());
  }
  if (key === 'reviewRewards' && rule.mode === 'on') {
    const { reviewFundingGuards } =
      await import('../incentives/review-reward-funding');
    const effective = typeof starts === 'number' ? starts : now;
    const funding =
      effective >= rule.reviewEndsAt!
        ? null
        : await reviewFundingGuards(db, rule, effective);
    if (!funding)
      throw new ControlConflict(
        'Review points need a funded loyalty programme and a working review ledger. Check the programme and dates before turning this on.',
      );
    guards.push(...funding);
  }
  if (
    (key === 'warehouseInventory' || key === 'warehouseBilling') &&
    ['selected', 'on'].includes(rule.mode)
  ) {
    const { warehouseReadiness } =
      await import('../orders/warehouse-inventory');
    const station = await warehouseReadiness(db, starts ?? now).catch(
      () => null,
    );
    if (!station?.ready)
      throw new ControlConflict(
        'Open Warehouse stock. Check a bin, print and scan a sample and confirm the courier. The check must still be valid at the start time.',
      );
    guards.push(...station.guards());
  }
  if (
    revision !== before.revision ||
    currentStart !== (before.planned?.at ?? null)
  )
    throw new ControlConflict(conflict);
  const plan = starts === null ? null : { at: starts, rule };
  const updated: Setting = {
    revision: crypto.randomUUID(),
    rule: plan ? before.rule : rule,
    planned: plan,
  };
  if (
    JSON.stringify(before.rule) === JSON.stringify(updated.rule) &&
    JSON.stringify(before.planned) === JSON.stringify(plan)
  )
    throw new RangeError('Choose a change before saving.');
  const name = storageKey(key);
  const raw = JSON.stringify(updated);
  const extra: D1PreparedStatement[] = [];
  const categories = activeStepCategories(rule);
  if (categories.length && ['on', 'selected'].includes(rule.mode)) {
    const query =
      'SELECT COUNT(*) AS total FROM categories WHERE is_active=1 AND id IN (' +
      categories.map(() => '?').join(',') +
      ')';
    const count = await db
      .prepare(query)
      .bind(...categories)
      .first<{ total: number }>();
    if (Number(count?.total) !== categories.length)
      throw new RangeError(
        'A category is no longer available. Choose another category or remove the step.',
      );
    extra.push(
      ...offerGuard(
        db,
        '(SELECT total FROM (' + query + ') AS chosen_categories)=?',
        [...categories, categories.length],
      ),
    );
  }
  // Keep each validation query and guard below the D1 parameter limit.
  for (let offset = 0; offset < rule.shops.length; offset += 50) {
    const batch = rule.shops.slice(offset, offset + 50);
    const query =
      'SELECT id FROM seller_profiles WHERE id IN (' +
      batch.map(() => '?').join(',') +
      ')';
    const ids = new Set(
      (
        await db
          .prepare(query)
          .bind(...batch)
          .all<{ id: string }>()
      ).results.map((s) => s.id),
    );
    if (batch.some((id) => !ids.has(id)))
      throw new RangeError(
        'A selected shop is missing. Refresh and choose again.',
      );
    extra.push(
      ...offerGuard(
        db,
        '(SELECT COUNT(*) FROM (' + query + ') AS selected_shops)=?',
        [...batch, batch.length],
      ),
    );
  }
  if (starts !== null)
    extra.push(...offerGuard(db, checkoutCommitClock(db) + ' < ?', [starts]));
  if (decision) extra.push(...decision.statements);
  else if (needsConfirmation(key, rule, starts)) {
    const review = await planReview(
      db,
      actor,
      now,
      {
        key,
        rule,
        revision: before.revision,
        currentStart: before.planned?.at ?? null,
        starts,
        reason: reason.trim(),
      },
      before,
    );
    if (expectsReview !== undefined && expectsReview !== review.hold)
      throw new ControlConflict(
        'The review steps changed. Refresh and check your choice again.',
      );
    extra.push(...review.statements);
    if (review.hold) {
      await commitControl(db, [...guards, ...extra]);
      return;
    }
  }
  const write = before.revision
    ? db
        .prepare(
          'UPDATE marketplace_settings SET value=?,updated_by=?,updated_at=? WHERE `key`=? AND HEX(value)=HEX(?)',
        )
        .bind(raw, actor, now, name, prior.raw)
    : db
        .prepare(
          'INSERT INTO marketplace_settings (value,updated_by,updated_at,`key`) VALUES (?,?,?,?)',
        )
        .bind(raw, actor, now, name);
  await commitControl(db, [
    ...guards,
    ...extra,
    write,
    ...offerGuard(
      db,
      'EXISTS(SELECT 1 FROM marketplace_settings WHERE `key`=? AND HEX(value)=HEX(?))',
      [name, raw],
    ),
    db
      .prepare(`INSERT INTO audit_logs (id,actor_id,action,subject_type,subject_id,reason,previous_json,next_json,created_at)
        VALUES (?,?,?,'feature',?,?,?,?,?)`)
      .bind(
        crypto.randomUUID(),
        actor,
        changeAction,
        key,
        reason.trim(),
        JSON.stringify(before),
        decision ? JSON.stringify({ ...updated, request: decision.request }) : raw,
        now,
      ),
  ]);
}
async function commitControl(
  db: D1Database,
  statements: D1PreparedStatement[],
) {
  try {
    await db.batch(statements);
  } catch (error) {
    if (/constraint|guard|duplicate entry/i.test(String(error)))
      throw new ControlConflict(conflict);
    throw error;
  }
}
