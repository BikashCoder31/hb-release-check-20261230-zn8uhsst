import { checkoutCommitClock } from '../checkout/commit-policy-guards';

// The staff order page needs the packing status only. Keep design messages
// and customer decisions in the private conversation with the seller.
export async function customProductionStatus(db: D1Database, orderId: string) {
  const result = await db
    .prepare(`SELECT
    COUNT(CASE WHEN h.revision=0 THEN 1 END) AS waiting,
    COUNT(CASE WHEN h.revision>0 THEN 1 END) AS started,
    MIN(CASE WHEN h.revision=0 THEN h.review_due_at END) AS deadline
    FROM order_items i JOIN order_fulfillment_holds h ON h.order_item_id=i.id
    WHERE i.order_id=? AND i.fulfillment_status<>'cancelled'
      AND h.source_type='custom_production' AND h.ended_at IS NULL
      AND (h.revision>0 OR h.review_due_at>${checkoutCommitClock(db)})`)
    .bind(orderId)
    .first<{ waiting: number; started: number; deadline: number | null }>();
  if (!result || (!Number(result.started) && !Number(result.waiting)))
    return null;
  return {
    waiting: Number(result.waiting),
    started: Number(result.started),
    deadline: result.deadline == null ? null : Number(result.deadline),
  };
}
