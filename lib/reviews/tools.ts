import { defaultSnoozeDays, reviewPrompts } from './options';
import { recordedOffer } from '../incentives/review-rewards';
import { readControl, showControl } from '../control-centre/access';
import { publicProductEligibility } from '../products/eligibility';
import { deliveredReviewSql, verifiedReviewSql } from './eligibility';

export async function reviewFormOptions(db: D1Database) {
  const [reviews, tags] = await Promise.all([
    readControl(db, 'reviews').catch(() => null),
    readControl(db, 'reviewTags').catch(() => null),
  ]);
  return {
    reviewWords: reviews?.setting.rule.reviewWords ?? reviewPrompts,
    tagsEnabled: Boolean(reviews?.enabled && tags?.enabled),
    tagChoices: tags?.enabled ? tags.setting.rule.tagChoices : undefined,
  };
}

export type PhotoPage = { ids: string[]; offered?: string[]; page: number; total: number; pages: number };
export async function reviewGallery(db: D1Database, productId: string, pageValue?: string): Promise<PhotoPage | null> {
  if (!await showControl(db, 'reviewGallery')) return null;
  const page = pageValue && /^[1-9]\d{0,6}$/.test(pageValue) ? Number(pageValue) : 1;
  const size = 8;
  const rows = await db.prepare(`SELECT f.id,COUNT(*) OVER () AS total,
    (SELECT a.next_json FROM audit_logs a WHERE a.subject_id=r.id AND a.actor_id=r.customer_id
      AND a.action='review.submitted' AND a.subject_type='product_review' ORDER BY a.created_at,a.id LIMIT 1) AS submission
    FROM review_photos f
    JOIN product_reviews r ON r.id=f.review_id JOIN products p ON p.id=r.product_id
    WHERE p.id=? AND r.status='published' AND ${verifiedReviewSql('r')} AND ${publicProductEligibility('p')}
      AND f.mime_type IN ('image/jpeg','image/png','image/webp')
    ORDER BY r.created_at DESC,r.id DESC,f.sort_order,f.id LIMIT ? OFFSET ?`)
    .bind(productId, size, (page - 1) * size).all<{id: string; total: number; submission: string|null}>();
  if (!rows.results.length) return page === 1 ? null : reviewGallery(db, productId);
  const total = Number(rows.results[0].total);
  // Expose only the public photo IDs that need the disclosure. Receipts stay private.
  const offered = rows.results.filter(row => recordedOffer(row.submission)).map(row => row.id);
  return {ids: rows.results.map(row => row.id), ...(offered.length ? {offered} : {}), page, total, pages: Math.ceil(total / size)};
}

export const voteTypes = "a.subject_type='product_review' AND a.action IN ('review.helpful','review.helpful_removed')";
export const editTypes = "a.subject_type='product_review' AND a.action IN ('review.edit_sent','review.edit_accepted','review.edit_declined')";
export const voteVersion = "CAST(json_extract(a.command_result_json,'$.version') AS INTEGER)";

export type HelpfulState = {count: number; selected: boolean; previous: string | null; version: number; allowed: boolean};

// A changed review starts with no votes. Only the last decision of each
// customer on this version counts, including a decision to remove a vote.
export async function helpfulStates(db: D1Database, ids: readonly string[], actorId?: string) {
  const results = new Map<string, HelpfulState>();
  if (!ids.length) return results;
  const placeholders = ids.map(() => '?').join(',');
  const rows = await db.prepare(`WITH votes AS (
      SELECT a.id,a.actor_id,a.subject_id,a.action,${voteVersion} AS version,
        ROW_NUMBER() OVER(PARTITION BY a.subject_id,a.actor_id,${voteVersion} ORDER BY a.created_at DESC,a.id DESC) AS position
      FROM audit_logs a WHERE ${voteTypes} AND a.subject_id IN (${placeholders})
    )
    SELECT r.id,r.updated_at AS version,CASE WHEN r.customer_id=? OR s.user_id=? THEN 0 ELSE 1 END AS allowed,
      SUM(CASE WHEN v.action='review.helpful' THEN 1 ELSE 0 END) AS count,
      MAX(CASE WHEN v.actor_id=? THEN v.id END) AS previous,
      MAX(CASE WHEN v.actor_id=? AND v.action='review.helpful' THEN 1 ELSE 0 END) AS selected
    FROM product_reviews r JOIN products p ON p.id=r.product_id JOIN seller_profiles s ON s.id=p.seller_id
    LEFT JOIN votes v ON v.subject_id=r.id AND v.version=r.updated_at AND v.position=1
    WHERE r.id IN (${placeholders}) AND r.status='published' AND ${verifiedReviewSql('r')} AND ${publicProductEligibility('p')}
    GROUP BY r.id,r.customer_id,s.user_id,r.updated_at`)
    .bind(...ids, actorId ?? null, actorId ?? null, actorId ?? null, actorId ?? null, ...ids)
    .all<{id: string; version: number; count: number; previous: string | null; selected: number; allowed: number}>();
  for (const row of rows.results) results.set(row.id, {count: Number(row.count), version: Number(row.version),
    selected: Number(row.selected) === 1, previous: row.previous, allowed: Number(row.allowed) === 1});
  return results;
}

export const lastEdit = (review: 'r' | 'product_reviews') => `(SELECT a.id FROM audit_logs a
  WHERE a.subject_id=${review}.id AND ${editTypes} ORDER BY a.created_at DESC,a.id DESC LIMIT 1)`;
export const pendingEdit = (review: 'r' | 'product_reviews') => `EXISTS(SELECT 1 FROM audit_logs pending_edit
  WHERE pending_edit.id=${lastEdit(review)} AND pending_edit.action='review.edit_sent')`;

export type ReviewEdit = {title: string; body: string; version: number; newRating?: number};
export type Quality = {service?: number; delivery?: number};
export type MyReview = ReviewEdit & {rating: number; id: string; previous: string | null; action: string | null};

export const snoozeMs = defaultSnoozeDays * 24 * 60 * 60 * 1000;
export const reminderSource = `FROM orders o LEFT JOIN audit_logs reminder ON reminder.id=(
    SELECT a.id FROM audit_logs a WHERE a.subject_type='order' AND a.subject_id=o.id AND a.actor_id=o.customer_id
      AND a.action IN ('review.remind_later','review.reminder_dismissed') ORDER BY a.created_at DESC,a.id DESC LIMIT 1)
  WHERE HEX(o.customer_id)=HEX(?) AND EXISTS(
    SELECT 1 FROM order_items i WHERE i.order_id=o.id AND i.product_id IS NOT NULL AND ${deliveredReviewSql('o','i')}
      AND NOT EXISTS(SELECT 1 FROM product_reviews r WHERE r.order_item_id=i.id))
    AND (reminder.id IS NULL OR (reminder.action='review.remind_later' AND COALESCE(CAST(json_extract(reminder.command_result_json,'$.until') AS INTEGER),reminder.created_at+${snoozeMs})<=?))`;

/** Optional in-app prompts only. Order links stay available when prompts are off. */
export async function reviewReminders(db: D1Database, actorId: string, now = Date.now()) {
  return (await reminderOptions(db, actorId, now)).previous;
}
export async function reminderOptions(db: D1Database, actorId: string, now = Date.now()) {
  const choices = new Map<string, string | null>();
  try {
    const reminders = await readControl(db, 'reviewReminders', null, now);
    if (!reminders.enabled) return { previous: choices };
    const rows = await db.prepare(`SELECT o.id,reminder.id AS previous ${reminderSource}
      ORDER BY o.created_at DESC,o.id DESC LIMIT 3`).bind(actorId, now)
      .all<{id: string; previous: string | null}>();
    for (const row of rows.results) choices.set(row.id, row.previous);
    const words = await readControl(db, 'reviews', null, now);
    return {previous: choices, days: reminders.setting.rule.snoozeDays, heading: words.setting.rule.reviewWords?.heading};
  } catch { return { previous: new Map<string, string | null>() }; }
}

export async function ownReviewTools(db: D1Database, orderId: string, actorId: string) {
  const rows = await db.prepare(`SELECT i.id AS itemId,r.id,r.title,r.body,r.rating,r.updated_at AS version,
      e.id AS previous,e.action,q.command_result_json AS quality
    FROM order_items i JOIN orders o ON o.id=i.order_id
    LEFT JOIN product_reviews r ON r.order_item_id=i.id AND r.customer_id=o.customer_id AND r.product_id=i.product_id AND r.status='published'
    LEFT JOIN audit_logs e ON e.id=${lastEdit('r')}
    LEFT JOIN audit_logs q ON q.subject_type='order_item' AND q.subject_id=i.id AND q.actor_id=o.customer_id AND q.action='review.quality'
    WHERE o.id=? AND HEX(o.customer_id)=HEX(?) AND ${deliveredReviewSql('o', 'i')} AND i.product_id IS NOT NULL`)
    .bind(orderId, actorId).all<MyReview & {itemId: string; quality: string | null}>();
  return new Map(rows.results.map(({itemId, quality, ...review}) => [itemId, {
    review: review.id ? {...review, title: review.title ?? '', version: Number(review.version)} : null,
    quality: quality ? JSON.parse(quality) as Quality : null,
  }]));
}

/** Staff-only projection, called after product.review. Unapproved wording
 * stays separate from public review text, seller replies and public tags. */
export async function pendingReviewEdits(db: D1Database, ids: readonly string[]) {
  const edits = new Map<string, ReviewEdit & {proposal: string}>();
  if (!ids.length) return edits;
  const rows = await db.prepare(`SELECT r.id,e.id AS proposal,e.command_result_json AS draft FROM product_reviews r
    JOIN audit_logs e ON e.id=${lastEdit('r')} AND e.actor_id=r.customer_id AND e.action='review.edit_sent'
    WHERE r.status='published' AND r.id IN (${ids.map(() => '?').join(',')}) AND ${verifiedReviewSql('r')}`)
    .bind(...ids).all<{id: string; proposal: string; draft: string}>();
  for (const row of rows.results) {
    const {title, body, version, newRating} = JSON.parse(row.draft) as ReviewEdit;
    edits.set(row.id, {title, body, version, ...(newRating ? {newRating} : {}), proposal: row.proposal});
  }
  return edits;
}

/** Private scores are never included in product stars or public review data. */
export async function qualitySummary(db: D1Database) {
  const score = (field: keyof Quality) => `CAST(json_extract(command_result_json,'$.${field}') AS INTEGER)`;
  const row = await db.prepare(`SELECT COUNT(${score('service')}) AS serviceCount, AVG(${score('service')}) AS service,
    COUNT(${score('delivery')}) AS deliveryCount, AVG(${score('delivery')}) AS delivery
    FROM audit_logs WHERE action='review.quality' AND subject_type='order_item'`)
    .first<{serviceCount: number; service: number | null; deliveryCount: number; delivery: number | null}>();
  return row;
}
