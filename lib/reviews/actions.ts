import { assertCurrentCustomerScope, CURRENT_CUSTOMER_ROLE_SQL } from '../auth/customer-scope';
import { readControl } from '../control-centre/access';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { activePayoutSuperAdminSql as activeSuperAdmin } from '../payments/payout-actor-scope';
import { publicProductEligibility } from '../products/eligibility';
import { offerGuard, productStaffPartyGuards } from '../products/offer-support';
import { commandReceipt } from '../workflows/contracts';
import { deliveredReviewSql, verifiedReviewSql } from './eligibility';
import { defaultSnoozeDays } from './options';
import { lastEdit, reminderSource, voteTypes, voteVersion, type Quality, type ReviewEdit } from './tools';

export class ReviewActionError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}
const stale = () => new ReviewActionError('This page changed. Refresh it before trying again.');
const invalid = () => new ReviewActionError('Check your choices and try again.', 400);

type Action =
  | {kind: 'helpful'; selected: boolean; version: number; previous: string | null}
  | ({kind: 'edit'; previous: string | null} & ReviewEdit)
  | ({kind: 'quality'} & Quality)
  | {kind: 'reminder'; choice: 'later' | 'dismiss'; days?: number; previous: string | null}
  | {kind: 'decision'; publish: boolean; previous: string; reason: string};

const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(id);

function validate(data: Record<string, unknown>, staff: boolean): Action {
  const {kind, previous, version, title, body, selected, publish, reason} = data;
  const only = (...keys: string[]) => Object.keys(data).every(name => ['kind', 'requestId', ...keys].includes(name));
  if (staff) {
    if (kind !== 'decision' || !only('previous', 'publish', 'reason') || !validId(previous) ||
        typeof publish !== 'boolean' || typeof reason !== 'string' || reason.trim().length < 8 || reason.length > 1000)
      throw invalid();
    return {kind, previous, publish, reason: reason.trim()};
  }
  if (kind === 'quality' && only('service', 'delivery')) {
    const scores: Quality = {};
    for (const field of ['service', 'delivery'] as const) {
      const value = data[field];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5) throw invalid();
      scores[field] = value;
    }
    if (!scores.service && !scores.delivery) throw invalid();
    return {kind, ...scores};
  }
  if (kind === 'reminder' && only('choice', 'previous', 'days') && (previous === null || validId(previous)) &&
      (data.choice === 'later' || data.choice === 'dismiss')) {
    if (data.days === undefined) return {kind, choice: data.choice, previous};
    if (data.choice !== 'later' || typeof data.days !== 'number' || !Number.isInteger(data.days) || data.days < 1 || data.days > 90) throw invalid();
    return {kind, choice: data.choice, previous, days: data.days};
  }
  if (previous !== null && !validId(previous) || typeof version !== 'number' || !Number.isSafeInteger(version))
    throw invalid();
  if (kind === 'helpful' && only('selected', 'version', 'previous') && typeof selected === 'boolean')
    return {kind, selected, version, previous};
  if (kind === 'edit' && only('title', 'body', 'version', 'previous', 'newRating') && typeof title === 'string' &&
      typeof body === 'string' && title.length <= 120 && body.length <= 2000) {
    const {newRating} = data;
    if (newRating !== undefined && (typeof newRating !== 'number' || !Number.isInteger(newRating) || newRating < 1 || newRating > 5)) throw invalid();
    return {kind, version, previous, title: title.trim(), body: body.trim(), ...(newRating ? {newRating} : {})};
  }
  throw invalid();
}

function actionName(action: Action) {
  switch (action.kind) {
    case 'helpful': return action.selected ? 'review.helpful' : 'review.helpful_removed';
    case 'edit': return 'review.edit_sent';
    case 'decision': return action.publish ? 'review.edit_accepted' : 'review.edit_declined';
    case 'quality': return 'review.quality';
    case 'reminder': return action.choice === 'later' ? 'review.remind_later' : 'review.reminder_dismissed';
  }
}

export async function saveReviewAction(db: D1Database, actorId: string, id: string, data: Record<string, unknown>, staff = false) {
  const {requestId} = data;
  if (!validId(id) || !validId(requestId)) throw invalid();
  const action = validate(data, staff);
  const ctx = {actorId, requestId, expectedRevision: action.kind === 'quality' ? null : action.previous, now: Date.now()};
  const statements: D1PreparedStatement[] = [];
  if (action.kind === 'decision') {
    const guard = await staffMutationGuard(db, actorId, 'product.review', ReviewActionError);
    statements.push(...guard.statements);
  } else {
    await assertCurrentCustomerScope(db, actorId);
    statements.push(...offerGuard(db, `EXISTS (SELECT 1 FROM users WHERE HEX(id)=HEX(?) AND HEX(status)=HEX('active')
      AND ${CURRENT_CUSTOMER_ROLE_SQL})`, [actorId]));
  }
  const receipt = () => commandReceipt(db, ctx, {action: actionName(action), subjectId: id,
    subjectType: action.kind === 'quality' ? 'order_item' : action.kind === 'reminder' ? 'order' : 'product_review',
    ...(action.kind === 'decision' ? {auditReason: action.reason} : {})}, action);
  const receiptRow = await receipt().catch(error => {
    if (error instanceof Error && error.message.includes('already used')) throw stale();
    throw error;
  });
  if (receiptRow.replayed) return;
  const feature = action.kind === 'reminder' ? 'reviewReminders' : action.kind === 'quality' ? 'reviewService' : action.kind === 'edit' ? 'reviewEdits'
    : action.kind === 'helpful' && action.selected ? 'reviewHelpful' : null;
  if (feature) {
    const control = await readControl(db, feature);
    if (!control.enabled) throw new ReviewActionError('This option is paused. Your earlier choices are saved.');
    if (action.kind === 'reminder' && action.choice === 'later' &&
      (action.days ?? defaultSnoozeDays) !== (control.setting.rule.snoozeDays ?? defaultSnoozeDays)) throw stale();
    statements.push(...control.guards());
  }
  let result: object;
  if (action.kind === 'reminder') {
    const eligible = `EXISTS(SELECT 1 ${reminderSource} AND HEX(o.id)=HEX(?) AND COALESCE(reminder.id,'')=?)`;
    const values = [actorId, ctx.now, id, action.previous ?? ''];
    if (!await db.prepare(`SELECT 1 WHERE ${eligible}`).bind(...values).first()) throw stale();
    statements.push(...offerGuard(db, eligible, values));
    result = {until: action.choice === 'later' ? ctx.now + (action.days ?? defaultSnoozeDays) * 86400000 : null};
  } else if (action.kind === 'quality') {
    // A private score does not depend on submitting a public review.
    const eligible = `EXISTS(SELECT 1 FROM order_items i JOIN orders o ON o.id=i.order_id
      WHERE HEX(i.id)=HEX(?) AND HEX(o.customer_id)=HEX(?) AND i.product_id IS NOT NULL AND ${deliveredReviewSql('o', 'i')})
      AND NOT EXISTS(SELECT 1 FROM audit_logs WHERE action='review.quality' AND subject_type='order_item' AND subject_id=?)`;
    const values = [id, actorId, id];
    if (!await db.prepare(`SELECT 1 WHERE ${eligible}`).bind(...values).first()) throw stale();
    statements.push(...offerGuard(db, eligible, values));
    result = action;
  } else {
    const voting = action.kind === 'helpful';
    const source = `FROM product_reviews r JOIN products p ON p.id=r.product_id JOIN seller_profiles s ON s.id=p.seller_id
      WHERE HEX(r.id)=HEX(?) AND r.status='published' AND ${verifiedReviewSql('r')}
      ${voting ? `AND r.customer_id<>? AND s.user_id<>? AND ${publicProductEligibility('p')}`
        : action.kind === 'decision' ? `AND (r.customer_id<>? OR ${activeSuperAdmin('r.customer_id')})` : 'AND HEX(r.customer_id)=HEX(?)'}`;
    const params = voting ? [id, actorId, actorId] : [id, actorId];
    const review = await db.prepare(`SELECT r.product_id AS productId, r.title,r.body,r.rating,r.updated_at AS version,r.customer_id AS author ${source}`)
      .bind(...params).first<ReviewEdit & {productId: string; author: string; rating: number}>();
    if (!review) throw new ReviewActionError('This review is unavailable for your account.', 403);
    if (action.kind !== 'decision' && Number(review.version) !== action.version) throw stale();
    const last = voting ? `(SELECT a.id FROM audit_logs a WHERE a.subject_id=r.id AND ${voteTypes}
      AND a.actor_id=? AND ${voteVersion}=r.updated_at ORDER BY a.created_at DESC,a.id DESC LIMIT 1)` : lastEdit('r');
    const condition = `EXISTS(SELECT 1 ${source} AND r.updated_at=? AND COALESCE(${last},'')=?)`;
    const values = [...params, review.version, ...(voting ? [actorId] : []), action.previous ?? ''];
    if (!await db.prepare(`SELECT 1 WHERE ${condition}`).bind(...values).first()) throw stale();
    statements.push(...offerGuard(db, condition, values));
    const prior = action.previous ? await db.prepare(`SELECT actor_id AS actor,action,created_at AS at,command_result_json AS draft
      FROM audit_logs WHERE id=? AND subject_id=?`).bind(action.previous, id)
      .first<{actor: string; action: string; at: number; draft: string}>() : null;
    ctx.now = Math.max(Date.now(), Number(prior?.at ?? 0) + 1, Number(review.version) + 1);
    if (action.kind === 'helpful') {
      if ((prior?.action === 'review.helpful') === action.selected) throw stale();
      result = {version: action.version};
    } else if (action.kind === 'edit') {
      if (prior?.action === 'review.edit_sent') throw new ReviewActionError('Your changes are already waiting for review.');
      if (action.title === (review.title ?? '') && action.body === review.body && (!action.newRating || action.newRating === review.rating))
        throw new ReviewActionError('Change the stars, title or review before sending.', 400);
      result = {...action, before: {title: review.title, body: review.body, rating: review.rating}};
    } else {
      if (prior?.action !== 'review.edit_sent' || prior.actor !== review.author) throw stale();
      const draft = JSON.parse(prior.draft) as ReviewEdit;
      if (draft.version !== Number(review.version)) throw stale();
      statements.push(...await productStaffPartyGuards(db, actorId, review.productId));
      if (action.publish) {
        const rating = draft.newRating ?? review.rating;
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw stale();
        statements.push(db.prepare(`UPDATE product_reviews SET title=?,body=?,rating=?,updated_at=?
          WHERE id=? AND status='published' AND updated_at=?`).bind(draft.title || null, draft.body, rating, ctx.now, id, draft.version));
        statements.push(...offerGuard(db, `EXISTS(SELECT 1 FROM product_reviews WHERE id=? AND status='published'
          AND updated_at=? AND HEX(COALESCE(title,''))=HEX(?) AND HEX(body)=HEX(?) AND rating=?)`, [id, ctx.now, draft.title, draft.body, rating]));
      }
      result = {proposal: action.previous};
    }
  }
  try {
    await db.batch([...statements, receiptRow.insert(result)]);
  } catch {
    if ((await receipt()).replayed) return;
    throw stale();
  }
}
