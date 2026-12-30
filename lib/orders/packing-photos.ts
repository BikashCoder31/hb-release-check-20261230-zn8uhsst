import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import { independentOrderItemSql } from '../payments/company-owned';
import { offerGuard } from '../products/offer-support';
import { releasedSellerOrder } from './packing-slip';

export async function packingPhotoStorageReady(db: D1Database) {
  try {
    await db
      .prepare(
        'SELECT id,order_id,order_item_id,seller_id,actor_id,request_id,object_key,mime_type,size_bytes,sha256,created_at FROM seller_dispatch_evidence WHERE 1=0',
      )
      .all();
    return true;
  } catch {
    return false;
  }
}

export type PhotoNeed = { id: string; saved: boolean };
type Row = {
  id: string;
  amount: number;
  category: string | null;
  photo: string | null;
  stamp: string;
};

export async function photosForPacking(
  db: D1Database,
  orderId: string,
  sellerId: string,
  actor: string,
) {
  const now = checkoutCommitClock(db);
  const time = await db
    .prepare('SELECT ' + now + ' AS now')
    .first<{ now: number }>();
  const control = await readControl(
    db,
    'packingPhotos',
    sellerId,
    Number(time!.now),
  );
  const needs: PhotoNeed[] = [];
  if (!control.enabled)
    return { needs, guards: () => [], after: control.guards, enabled: false };
  const { photoRupees, fragileCategories } = control.setting.rule;
  // A single rule covers all private uploads and the final "ready" write.
  // Do not count old test images, a previous owner or a different item.
  // Warehouse release waits for the seller's photo and readiness. Its
  // handoff-only hold stays in force until staff release the packed lot.
  const source = `SELECT i.id,i.line_total_paisa AS amount,p.category_id AS category,
 (SELECT e.id FROM seller_dispatch_evidence e WHERE e.order_id=i.order_id AND e.order_item_id=i.id
    AND e.seller_id=i.seller_id AND e.actor_id=u.id AND e.id LIKE 'pack-%-hbproof1'
    AND e.created_at>=COALESCE((SELECT MAX(t.created_at) FROM order_item_status_events t
       WHERE t.order_item_id=i.id AND t.to_status='packing'),0) LIMIT 1) AS photo,
 JSON_ARRAY(i.id,i.quantity,i.product_id,i.line_total_paisa,p.category_id,i.fulfillment_request_id) AS stamp
 FROM orders o JOIN order_items i ON i.order_id=o.id
 JOIN seller_profiles s ON s.id=i.seller_id JOIN users u ON u.id=s.user_id
 LEFT JOIN products p ON p.id=i.product_id AND p.seller_id=i.seller_id
 WHERE o.id=? AND HEX(i.seller_id)=HEX(?) AND HEX(u.id)=HEX(?) AND i.fulfillment_status='packing'
 AND ${independentOrderItemSql('i')} AND ${releasedSellerOrder(now)}
 AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id AND h.ended_at IS NULL
   AND NOT (h.source_type='warehouse_inventory' AND h.prevents_preparation=0 AND h.prevents_handoff=1))
 ORDER BY i.id`;
  const params = [orderId, sellerId, actor];
  const rows = (
    await db
      .prepare(source)
      .bind(...params)
      .all<Row>()
  ).results;
  for (const row of rows) {
    if (
      row.amount >= photoRupees! * 100 ||
      (row.category !== null && fragileCategories?.includes(row.category))
    )
      needs.push({ id: row.id, saved: !!row.photo });
  }
  // Guard before any status write. A changed value, hold, category or photo
  // between review and commit must cause another review.
  function guards() {
    const guards: D1PreparedStatement[] = [];
    guards.push(
      ...offerGuard(db, `(SELECT COUNT(*) FROM (${source}) eligible)=?`, [
        ...params,
        rows.length,
      ]),
    );
    for (let offset = 0; offset < rows.length; offset += 36) {
      const part = rows.slice(offset, offset + 36);
      const clauses = part.map(
        () => "(HEX(stamp)=HEX(?) AND HEX(COALESCE(photo,''))=HEX(?))",
      );
      guards.push(
        ...offerGuard(
          db,
          `(SELECT COUNT(*) FROM (${source}) AS eligible WHERE ${clauses.join(' OR ')})=?`,
          [
            ...params,
            ...part.flatMap((row) => [row.stamp, row.photo ?? '']),
            part.length,
          ],
        ),
      );
    }
    return guards;
  }
  return {
    needs,
    guards,
    after: control.guards,
    enabled: true,
    items: rows.map((row) => row.id),
  };
}
