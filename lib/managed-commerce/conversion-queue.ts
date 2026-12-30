import { readControl, showControl } from '../control-centre/access';
import { allowed, prerequisites } from '../control-centre/features';
import { staffReadGuard } from '../db/repositories/staff-mutation-guard';
import type { RuntimeEnvironment } from '../staging/environment';
import { ManagedMakerAuthorizationError } from './maker-authority';
import { timingJoin } from './conversion-timing';
import { upgradeOptions } from './upgrade-assistance';
import { getUpgradeReview, independentReviewSql } from './upgrade-review';

type Request = {
  sellerId: string;
  name: string;
  step: 'evidence' | 'grant' | 'submit' | 'correct' | 'schedule' | 'fee_hold';
  at: number;
};

const limit = 20;

// Read only the last decision, including while a switch is paused. No uploaded
// evidence, owner identifiers, fee or notes belong in this list.
export async function conversionQueue(
  db: D1Database,
  ctx: {
    role: 'admin' | 'super_admin';
    actorId: string;
    page: number;
    now: number;
  },
) {
  const { actorId, role, page, now } = ctx;
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000)
    throw new RangeError('Choose a review page.');
  await staffReadGuard(
    db,
    actorId,
    ['seller.application.review'],
    ManagedMakerAuthorizationError,
    role,
  );
  const extract =
    (db as D1Database & { dialect?: string }).dialect === 'mariadb'
      ? 'JSON_VALUE'
      : 'json_extract';
  const helper = `${extract}(a.command_result_json,'$.helper.id')`;
  // Apply both shop pilots before pagination. Reviewers must still see
  // existing decisions even when new assistance or activation is paused.
  const filters: string[] = [];
  const values: string[] = [];
  const key = 'conversionAssistance';
  const selected =
    extract === 'JSON_VALUE'
      ? "SELECT HEX(shop) FROM JSON_TABLE(?, '$[*]' COLUMNS (shop VARCHAR(191) PATH '$')) selected_shops"
      : 'SELECT HEX(value) FROM json_each(?)';
  for (const feature of [key, ...prerequisites(key)] as const) {
    const rule = await readControl(db, feature, null, now)
      .then(({ setting }) => setting.rule)
      .catch(() => null);
    if (rule && allowed(rule)) continue;
    if (rule?.mode !== 'selected') {
      filters.push('AND 0=1');
      break;
    }
    filters.push(`AND HEX(s.id) IN (${selected})`);
    values.push(JSON.stringify(rule.shops));
  }
  const waiting = `${extract}(a.command_result_json,'$.evidence.stage')='waiting'`;
  const invitation = `${extract}(a.command_result_json,'$.status')='grant' AND HEX(${helper})=HEX(?) ${filters.join(' ')}`;
  const roleScope =
    role === 'admin'
      ? invitation
      : `((${invitation}) OR ${waiting} OR ${extract}(a.command_result_json,'$.status') IN ('submit','correct','schedule','fee_hold'))`;
  const rows = (
    await db
      .prepare(`SELECT s.id AS sellerId,s.trading_name AS name,
   CASE WHEN ${role === 'super_admin' ? waiting : '0=1'} THEN 'evidence' WHEN timing.id IS NOT NULL THEN 'schedule' ELSE ${extract}(a.command_result_json,'$.status') END AS step,a.created_at AS at
   FROM audit_logs a ${timingJoin} JOIN seller_profiles s ON s.id=a.subject_id
   JOIN seller_participation_profiles p ON p.seller_id=s.id
   JOIN users u ON u.id=s.user_id AND u.status='active'
   WHERE a.subject_type='seller_conversion' AND ${roleScope}
   AND HEX(${extract}(a.command_result_json,'$.owner'))=HEX(s.user_id)
   AND s.user_id<>? AND p.participation_route='managed_maker' AND p.application_stage='active'
   AND EXISTS(SELECT 1 FROM user_roles r WHERE r.user_id=u.id AND r.role='customer')
   AND NOT EXISTS(SELECT 1 FROM seller_restrictions r WHERE r.seller_id=s.id AND (r.mode='disabled' OR (r.mode='suspended' AND r.suspended_until>?)))
   AND ${independentReviewSql('s.id')}
   AND NOT EXISTS(SELECT 1 FROM audit_logs newer WHERE newer.subject_type=a.subject_type AND newer.subject_id=a.subject_id
       AND (newer.created_at>a.created_at OR (newer.created_at=a.created_at AND newer.id>a.id)))
   ORDER BY a.created_at,s.id LIMIT ? OFFSET ?`)
      .bind(
        actorId,
        ...values,
        actorId,
        now,
        actorId,
        actorId,
        actorId,
        limit + 1,
        (page - 1) * limit,
      )
      .all<Request>()
  ).results;
  return { page, requests: rows.slice(0, limit), more: rows.length > limit };
}
export type ConversionQueueData = Awaited<ReturnType<typeof conversionQueue>>;

// Show the owner's recovery path even when new applications have stopped.
export async function registrationEntry(
  db: D1Database,
  ctx: {
    sellerId: string;
    actorId: string;
    native: boolean;
    environment: RuntimeEnvironment;
  },
) {
  const { sellerId, actorId, native, environment } = ctx;
  if (!native && !environment.simulationAllowed) return null;
  const row = await db
    .prepare(`SELECT p.participation_route AS route FROM seller_profiles s JOIN seller_participation_profiles p ON p.seller_id=s.id
 WHERE s.id=? AND HEX(s.user_id)=HEX(?) AND p.application_stage='active'`)
    .bind(sellerId, actorId)
    .first<{ route: string }>();
  if (!row) return null;
  const history = native
    ? await db
        .prepare(
          "SELECT command_result_json AS json FROM audit_logs WHERE subject_type='seller_conversion' AND subject_id=? ORDER BY created_at DESC,id DESC LIMIT 1",
        )
        .bind(sellerId)
        .first<{ json: string }>()
    : null;
  const saved = history
    ? (JSON.parse(history.json) as { owner: string })
    : null;
  if (saved?.owner === actorId) return 'Registration request and history';
  const maker = row.route === 'managed_maker';
  const now = Date.now();
  if (native) {
    if (maker && (await showControl(db, 'sellerConversion', sellerId)))
      return 'Become a Registered Seller';
  } else {
    if (maker && (await showControl(db, 'makerRequests', sellerId)))
      return 'Practise registering this shop';
    const earlier = await db
      .prepare(
        'SELECT 1 FROM seller_route_transition_applications WHERE seller_id=? AND requested_by=? LIMIT 1',
      )
      .bind(sellerId, actorId)
      .first();
    if (earlier) return 'Practice request and history';
    if (
      maker &&
      (await upgradeOptions(db, { ...ctx, now })).options.help.granted
    )
      return 'Manage staff help with practice registration';
  }
  // Readiness has its own shop rule. A pause still allows corrections and history.
  if (maker && (await getUpgradeReview(db, { ...ctx, now, staff: false })))
    return 'Check the current shop record';
  return null;
}
