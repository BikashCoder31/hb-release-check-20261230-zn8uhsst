import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import type { PrintDefaults } from '../control-centre/packing';
import { storageKey, unpack } from '../control-centre/access';
import { allowed, currentSetting } from '../control-centre/features';
import { independentOrderItemSql } from '../payments/company-owned';
import { offerGuard } from '../products/offer-support';
import {
  captureOrderOfferSnapshot,
  type OrderOfferSnapshot,
} from '../products/offer-order-contract';
import {
  latestPackingEventSql,
  packingDecision,
  packingListForParcel,
} from './packing-change';
import type { PackingAction } from './packing-options';

export type PackingSeller = {
  userId: string;
  authSubject: string;
  sellerId: string;
};
type Line = {
  name: string;
  sku: string;
  quantity: number;
  offer: Pick<
    OrderOfferSnapshot,
    | 'sku'
    | 'selection'
    | 'legacySelectionUnknown'
    | 'baseUnit'
    | 'unitsPerOffer'
  > | null;
};
export type PackingSlip = {
  printing?: PrintDefaults;
  orderNumber: string;
  lines: Line[];
  instructions: string[];
};
type Row = {
  orderId: string;
  itemId: string;
  stage: 'confirmed' | 'packing' | 'ready_for_pickup';
  stamp: string;
  orderNumber: string;
  name: string;
  sku: string;
  quantity: number;
  snapshot: string | null;
  now: number;
  policy: string | null;
  ready: number;
  id: string | null;
  action: PackingAction;
  note: string;
};

// Reuse the current seller, payment and order checks for parcel storage.
export const releasedSellerOrder = (
  now: string,
) => `u.status='active' AND s.status='approved' AND EXISTS(SELECT 1 FROM user_roles ur WHERE ur.user_id=u.id AND ur.role='seller')
      AND NOT EXISTS(SELECT 1 FROM seller_restrictions sr WHERE sr.seller_id=s.id AND sr.obligation_mode<>'allow_existing'
        AND (sr.mode='disabled' OR (sr.mode='suspended' AND sr.suspended_until>${now})))
      AND o.status IN ('confirmed','packing','ready_for_pickup','dispatched')
      AND (o.payment_mode='cod' OR (o.payment_mode='prepaid' AND o.payment_status='paid'))
      AND NOT EXISTS(SELECT 1 FROM manual_payment_windows w WHERE w.order_id=o.id
        AND (w.released_at IS NULL OR w.paid_at IS NULL OR w.closed_at IS NOT NULL))
      AND NOT EXISTS(SELECT 1 FROM first_cod_reviews c WHERE c.order_id=o.id AND c.status<>'confirmed')`;

// This is a read-only document. The seller, release, parcel, instructions and
// scheduled policy all come from one database snapshot. Never filter held
// lines out of the slip and inadvertently present a partial parcel as complete.
function packingQuery(
  db: D1Database,
  orderIds: string[],
  seller: PackingSeller,
) {
  const now = checkoutCommitClock(db);
  const sql = `SELECT o.id AS orderId,i.id AS itemId,i.fulfillment_status AS stage,
    JSON_ARRAY(o.id,o.order_number,p.id,i.id,i.fulfillment_status,i.product_name_snapshot,i.sku_snapshot,
      i.quantity,os.snapshot_json,ev.id,ev.case_state,ev.note) AS stamp,
    o.order_number AS orderNumber,i.product_name_snapshot AS name,
    i.sku_snapshot AS sku,i.quantity,os.snapshot_json AS snapshot,${now} AS now,
    (SELECT value FROM marketplace_settings WHERE \`key\`=?) AS policy,
    ev.id,ev.case_state AS action,ev.note,
    CASE WHEN i.fulfillment_status IN ('confirmed','packing','ready_for_pickup')
      AND ${independentOrderItemSql('i')} AND r.portion_id=p.id AND r.released_at<=${now}
      AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id AND h.ended_at IS NULL)
      THEN 1 ELSE 0 END AS ready
    FROM orders o JOIN order_response_portions p ON p.order_id=o.id AND p.operator_mode='seller'
    JOIN seller_profiles s ON s.id=p.seller_id JOIN users u ON u.id=s.user_id
    JOIN order_items i ON i.order_id=o.id AND i.seller_id=s.id AND i.fulfillment_status<>'cancelled'
    LEFT JOIN order_response_items r ON r.order_item_id=i.id
    LEFT JOIN order_item_offer_snapshots os ON os.order_item_id=i.id
    LEFT JOIN order_response_events ev ON ev.id=(${latestPackingEventSql})
    WHERE o.id IN (${orderIds.map(() => '?').join(',')}) AND HEX(s.id)=HEX(?) AND HEX(u.id)=HEX(?) AND HEX(u.auth_subject)=HEX(?)
      AND ${releasedSellerOrder(now)}
      AND NOT EXISTS(SELECT 1 FROM shipping_jobs j WHERE j.order_id=o.id AND j.seller_id=s.id AND j.direction='outbound'
        AND j.status NOT IN ('pickup_requested','label_pending','label_ready','pickup_scheduled'))
    ORDER BY i.created_at,i.id`;
  return {
    sql,
    params: [
      storageKey('packingSlips'),
      ...orderIds,
      seller.sellerId,
      seller.userId,
      seller.authSubject,
    ],
  };
}

function makeSlip(results: Row[], seller: PackingSeller): PackingSlip | null {
  const row = results[0];
  if (!row || results.some((line) => !line.ready)) return null;
  const policy = currentSetting(unpack('packingSlips', row.policy), row.now);
  if (!allowed(policy.rule, seller.sellerId)) return null;
  const choice = packingDecision(
    row.id ? { id: row.id, action: row.action, note: row.note } : null,
  );
  const lines = results.map(({ name, sku, quantity, snapshot }) => {
    const offer = snapshot
      ? captureOrderOfferSnapshot(JSON.parse(snapshot))
      : null;
    // Explicitly project the saved display fields. Whole offer snapshots also
    // contain pricing, internal references and unrelated sales terms.
    return {
      name,
      sku: offer?.sku ?? sku,
      quantity,
      offer: offer
        ? {
            sku: offer.sku,
            selection: offer.selection,
            baseUnit: offer.baseUnit,
            unitsPerOffer: offer.unitsPerOffer,
            legacySelectionUnknown: offer.legacySelectionUnknown,
          }
        : null,
    };
  });
  return {
    printing: policy.rule.printing,
    orderNumber: row.orderNumber,
    lines,
    instructions: packingListForParcel(undefined, choice)?.checks ?? [],
  };
}

// A batch uses one snapshot, including blocked rows. Neither item IDs nor the
// internal stamps (which include the full snapshot) leave the server.
export async function readPackingParcels(
  db: D1Database,
  orderIds: string[],
  seller: PackingSeller,
) {
  const query = packingQuery(db, orderIds, seller);
  const { results } = await db
    .prepare(query.sql)
    .bind(...query.params)
    .all<Row>();
  const parcels = orderIds.map((orderId) => {
    const rows = results.filter((row) => row.orderId === orderId);
    const slip = makeSlip(rows, seller);
    if (!slip) return null;
    const stage = rows.some((row) => row.stage === 'confirmed')
      ? ('confirmed' as const)
      : rows.some((row) => row.stage === 'packing')
        ? ('packing' as const)
        : ('ready_for_pickup' as const);
    return {
      orderId,
      slip,
      stage,
      canStart:
        rows.length <= 60 && rows.every((row) => row.stage === 'confirmed'),
      stamps: rows.map((row) => row.stamp),
      choice: rows[0].id,
      itemIds: rows.map((row) => row.itemId),
    };
  });
  // Repeat the same eligibility predicate and match every line of the preview
  // in the write batch. A hold, partial cancellation or changed choice aborts it.
  function guards(startOnly = false) {
    const eligible = parcels
      .filter((row) => row !== null)
      .filter((row) => !startOnly || row.canStart);
    const stamps = eligible.flatMap((row) => row.stamps);
    const current = packingQuery(
      db,
      eligible.map((row) => row.orderId),
      seller,
    );
    const selected =
      (db as D1Database & { dialect?: string }).dialect === 'mariadb'
        ? "SELECT HEX(claim) FROM JSON_TABLE(?, '$[*]' COLUMNS (claim LONGTEXT PATH '$')) claims"
        : 'SELECT HEX(value) FROM json_each(?)';
    return offerGuard(
      db,
      `(SELECT COUNT(*)=? AND MIN(CASE WHEN ready=1 AND HEX(stamp) IN (${selected})
      THEN 1 ELSE 0 END)=1 FROM (${current.sql}) checked_lines)`,
      [stamps.length, JSON.stringify(stamps), ...current.params],
    );
  }
  return { parcels, guards, now: results[0]?.now ?? Date.now() };
}

export async function sellerPackingSlip(
  db: D1Database,
  orderId: string,
  seller: PackingSeller,
) {
  const result = await readPackingParcels(db, [orderId], seller);
  return result.parcels[0]?.slip ?? null;
}
