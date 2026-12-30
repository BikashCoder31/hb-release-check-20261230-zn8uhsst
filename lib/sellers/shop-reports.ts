import {
  assertCurrentCustomerScope,
  CURRENT_CUSTOMER_ROLE_SQL,
} from '../auth/customer-scope';
import { readControl } from '../control-centre/access';
import {
  getPublicMakerProfile,
  publicMakerSource,
} from '../db/repositories/customers';
import {
  staffMutationGuard,
  staffReadGuard,
} from '../db/repositories/staff-mutation-guard';
import { digestFormRequest } from '../forms/client-submission';
import { offerGuard } from '../products/offer-support';
import { publicProfileFieldSql } from './public-profile-sql';
import { validShopId } from './shop-following';
import { reviewOutcomes, shopConcerns } from './shop-report-options';

export class ShopReportError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
class Denied extends ShopReportError {
  constructor(message = 'Ask someone else on the team to check this report.') {
    super(message, 403);
  }
}
const conflict = 'This report has changed. Refresh the page to check it.';
const source = `FROM audit_logs a LEFT JOIN audit_logs review ON review.subject_type='shop_report_review'
  AND review.subject_id=a.id AND review.action='shop.report.reviewed'`;
const reported = `a.subject_type='shop_report' AND a.action='shop.reported'`;
const open = `${source} WHERE ${reported} AND a.actor_id=? AND a.subject_id=? AND a.reason=? AND review.id IS NULL`;
const independent = `(a.actor_id IS NULL OR a.actor_id<>?) AND (seller_profiles.user_id IS NULL OR seller_profiles.user_id<>?)`;
const reports = `${source} LEFT JOIN seller_profiles ON seller_profiles.id=a.subject_id WHERE ${reported} AND ${independent}`;

// Only a category is collected. Never put free text, contact details, or a
// customer's identity on the shop page or in a seller's activity report.
export async function reportShop(
  db: D1Database,
  actor: string,
  body: Record<string, unknown>,
) {
  const { shopId, reason, requestId } = body;
  if (
    Object.keys(body).some(
      (k) => !['shopId', 'reason', 'requestId'].includes(k),
    ) ||
    !validShopId(shopId) ||
    typeof reason !== 'string' ||
    !Object.hasOwn(shopConcerns, reason) ||
    typeof requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{8,100}$/.test(requestId)
  )
    throw new ShopReportError('Pick a shop and tell us what to check.', 400);
  await assertCurrentCustomerScope(db, actor);
  const id = 'shop-report-' + (await digestFormRequest([actor, requestId]));
  async function saved() {
    const row = await db
      .prepare(
        `SELECT subject_id AS shopId,reason FROM audit_logs a WHERE ${reported} AND id=? AND actor_id=?`,
      )
      .bind(id, actor)
      .first<{ shopId: string; reason: string }>();
    if (row && (row.shopId !== shopId || row.reason !== reason))
      throw new ShopReportError(conflict);
    return Boolean(row);
  }
  if (await saved()) return;
  const control = await readControl(db, 'shopReports', shopId);
  if (!control.enabled)
    throw new ShopReportError(
      'Shop reports are paused. You can still contact support.',
    );
  if ((await getPublicMakerProfile(db, shopId))?.id !== shopId)
    throw new ShopReportError('This shop is no longer public.');
  const duplicate = () =>
    db
      .prepare('SELECT 1 ' + open)
      .bind(actor, shopId, reason)
      .first();
  if (await duplicate()) return;
  try {
    await db.batch([
      ...control.guards(),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 FROM users WHERE id=? AND HEX(id)=HEX(?) AND HEX(status)=HEX('active')
        AND ${CURRENT_CUSTOMER_ROLE_SQL})`,
        [actor, actor],
      ),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 ${publicMakerSource()} AND HEX(seller_profiles.id)=HEX(?) AND seller_profiles.user_id<>?)`,
        [shopId, shopId, actor],
      ),
      ...offerGuard(db, `NOT EXISTS(SELECT 1 ${open})`, [
        actor,
        shopId,
        reason,
      ]),
      db
        .prepare(`INSERT INTO audit_logs(id,actor_id,subject_type,subject_id,action,reason,request_id,created_at)
        VALUES(?,?,'shop_report',?,'shop.reported',?,?,?)`)
        .bind(id, actor, shopId, reason, id, Date.now()),
    ]);
  } catch (error) {
    await assertCurrentCustomerScope(db, actor);
    if ((await saved()) || (await duplicate())) return;
    if (/guard|duplicate|constraint/i.test(String(error)))
      throw new ShopReportError(
        'Check that the shop is still open and belongs to someone else.',
      );
    throw error;
  }
}

export async function shopReportQueue(
  db: D1Database,
  actor: string,
  closed = false,
  page = 1,
) {
  await staffReadGuard(db, actor, ['case.manage'], Denied);
  const number =
    Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
  const rows = await db
    .prepare(`SELECT a.id,a.subject_id AS shopId,${publicProfileFieldSql('publicName')} AS name,
    a.reason,a.created_at AS reportedAt,review.reason AS outcome,review.created_at AS checkedAt
    ${reports} AND review.id IS ${closed ? 'NOT NULL' : 'NULL'}
    ORDER BY ${closed ? 'review.created_at DESC' : 'a.created_at ASC'},a.id LIMIT 21 OFFSET ?`)
    .bind(actor, actor, (number - 1) * 20)
    .all<{
      id: string;
      shopId: string;
      name: string | null;
      reason: keyof typeof shopConcerns;
      outcome: keyof typeof reviewOutcomes | null;
      reportedAt: number;
      checkedAt: number | null;
    }>();
  return {
    rows: rows.results.slice(0, 20),
    closed,
    page: number,
    more: rows.results.length > 20,
  };
}

// A pause stops intake only. Staff must still finish reports, even if the
// public page has since closed. One immutable outcome per report.
export async function reviewShopReport(
  db: D1Database,
  actor: string,
  body: Record<string, unknown>,
) {
  const { reportId, outcome } = body;
  if (
    Object.keys(body).some((k) => !['reportId', 'outcome'].includes(k)) ||
    typeof reportId !== 'string' ||
    !/^shop-report-[a-f0-9]{64}$/.test(reportId) ||
    typeof outcome !== 'string' ||
    !Object.hasOwn(reviewOutcomes, outcome)
  )
    throw new ShopReportError('Choose a report and what you did.', 400);
  const authority = await staffMutationGuard(db, actor, 'case.manage', Denied);
  const id = 'checked-' + reportId;
  async function saved() {
    const row = await db
      .prepare(`SELECT review.actor_id AS reviewer,review.reason AS outcome
      ${reports} AND a.id=?`)
      .bind(actor, actor, reportId)
      .first<{ reviewer: string | null; outcome: string | null }>();
    if (!row) throw new Denied();
    if (row.outcome && (row.reviewer !== actor || row.outcome !== outcome))
      throw new ShopReportError(conflict);
    return Boolean(row.outcome);
  }
  if (await saved()) return;
  try {
    await db.batch([
      ...authority.statements,
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 ${reports} AND a.id=? AND review.id IS NULL)`,
        [actor, actor, reportId],
      ),
      db
        .prepare(`INSERT INTO audit_logs(id,actor_id,subject_type,subject_id,action,reason,request_id,created_at)
        VALUES(?,?,'shop_report_review',?,'shop.report.reviewed',?,?,?)`)
        .bind(id, actor, reportId, outcome, id, Date.now()),
    ]);
  } catch (error) {
    await staffReadGuard(db, actor, ['case.manage'], Denied);
    if (await saved()) return;
    if (/guard|duplicate|constraint/i.test(String(error)))
      throw new ShopReportError(conflict);
    throw error;
  }
}
