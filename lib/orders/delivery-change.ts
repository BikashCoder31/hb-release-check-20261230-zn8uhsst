import {
  checkoutContactGuards,
  ContactVerificationError,
  requireCheckoutContactProof,
  type ContactActor,
} from '../auth/contact-verification';
import { normalizeNepalMobile } from '../auth/nepal-phone';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readDeliveryPricingSnapshot } from '../checkout/delivery-rates';
import { districtBelongsToProvince } from '../checkout/nepal-address';
import { checkoutFieldError } from '../checkout/validation';
import { readControl } from '../control-centre/access';
import { payableOrderTotalSql } from '../db/repositories/platform-service-fee';
import { ncmMariaDb } from '../delivery/ncm-settings';
import { digestFormRequest } from '../forms/client-submission';
import { calculateBenefitTotals } from '../incentives/benefit-combinations';
import { independentOrderItemSql } from '../payments/company-owned';
import { offerGuard } from '../products/offer-support';
import type { NepalAddress } from '../shipping/provider';
import { sellerParcelChangeSql } from './packing-change';

export class DeliveryChangeError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
const changed = () =>
  new DeliveryChangeError(
    'The order or delivery options changed. Refresh the order and check again.',
  );
const unsupported = () =>
  new DeliveryChangeError(
    'This parcel cannot be changed here. Contact support before pickup.',
  );
const invalid = () =>
  new DeliveryChangeError('Check the delivery details and try again.', 400);
const fields = ['locality', 'ward', 'landmark', 'postalCode'] as const;
type Details = Record<(typeof fields)[number], string> & { phone: string };
export type DeliveryChangeView = {
  sellerId: string;
  version: string;
  current: Details;
  municipality: string;
  district: string;
  verifiedPhone: string | null;
  correctedAt: number | null;
};
export type DeliveryReview = {
  next: Details;
  originalPaisa: number;
  revisedPaisa: number;
  deliveryPaisa: number;
  confirmation: string;
};

type Source = {
  orderId: string;
  sellerId: string;
  portionId: string;
  address: string;
  pricing: string;
  email: string;
  phone: string;
  total: number;
  previous: string | null;
  correctedAt: number | null;
  revision: number | null;
  merchandisePaisa: number;
  promoPaisa: number;
  referralPaisa: number;
  creditPaisa: number;
  deliveryPaisa: number;
  customerFeePaisa: number;
};
const owner = `EXISTS(SELECT 1 FROM users buyer JOIN user_roles role_row ON role_row.user_id=buyer.id
    WHERE buyer.id=o.customer_id AND HEX(buyer.id)=HEX(?) AND HEX(buyer.auth_subject)=HEX(?)
      AND buyer.status='active' AND role_row.role='customer')`;
const latest = `SELECT e.id FROM order_response_events e WHERE e.order_id=o.id AND e.portion_id=p.id
  AND e.kind='followup' AND e.case_id IS NULL AND e.source_key LIKE 'delivery-change:%'
  ORDER BY e.case_revision DESC LIMIT 1`;
const from = `FROM orders o JOIN order_response_portions p ON p.order_id=o.id
  JOIN seller_profiles s ON s.id=p.seller_id`;

// There is one destination per order. Only a single, released, independent
// seller parcel with no start, review, active hold or carrier work can change.
// A blank pickup request is local setup. It must still have the exact cash due.
export async function unstartedCodSql(db: D1Database, adjustment = false) {
  const bookings = await db
    .prepare(
      ncmMariaDb(db)
        ? "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='ncm_bookings'"
        : "SELECT 1 FROM sqlite_master WHERE type='table' AND name='ncm_bookings'",
    )
    .first();
  // Corrections change the shared destination and require one shop. An
  // adjustment instead replaces one parcel and recalculates all cash due.
  const sellerCount = adjustment
    ? '(SELECT COUNT(DISTINCT oi.seller_id) FROM order_items oi WHERE oi.order_id=o.id)'
    : '1';
  const itemScope = adjustment
    ? "NOT EXISTS(SELECT 1 FROM order_response_portions rel WHERE rel.id=r.portion_id AND rel.order_id=o.id AND rel.seller_id=i.seller_id AND rel.operator_mode='seller')"
    : 'i.seller_id<>p.seller_id OR r.portion_id<>p.id';
  return `p.operator_mode='seller' AND ${sellerParcelChangeSql(db, adjustment ? 'order_adjustment' : 'packing_change')}
    AND o.status='confirmed' AND o.delivery_for='self' AND o.recipient_email IS NULL
    AND o.payment_mode='cod' AND o.payment_status='pending' AND o.currency='NPR'
    AND o.cancellation_version=0 AND o.current_total_paisa IS NULL AND o.wallet_credit_paisa=0
    AND o.cancelled_at IS NULL AND o.delivered_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM first_cod_reviews c WHERE c.order_id=o.id)
    AND (SELECT COUNT(*) FROM shipments sh WHERE sh.order_id=o.id)=1
    AND EXISTS(SELECT 1 FROM shipments sh WHERE sh.order_id=o.id AND sh.status='pending'
      AND sh.provider='nepal_can_move_manual' AND sh.provider_shipment_id IS NULL AND sh.tracking_code IS NULL
      AND sh.payment_mode='cod' AND sh.cod_amount_paisa=o.grand_total_paisa AND sh.delivery_charge_paisa=o.delivery_charge_paisa)
    AND (SELECT COUNT(*) FROM payments pay WHERE pay.order_id=o.id)=1
    AND EXISTS(SELECT 1 FROM payments pay WHERE pay.order_id=o.id AND pay.method='cod'
      AND pay.provider='manual_cod' AND pay.status='pending' AND pay.currency=o.currency AND pay.amount_paisa=o.grand_total_paisa)
    AND NOT EXISTS(SELECT 1 FROM order_items i LEFT JOIN order_response_items r ON r.order_item_id=i.id WHERE i.order_id=o.id
      AND (${itemScope} OR i.fulfillment_status<>'confirmed' OR NOT ${independentOrderItemSql('i')}
        OR r.portion_id IS NULL OR r.released_at>${checkoutCommitClock(db)}
        OR r.progress_at IS NOT NULL OR r.exception_case_id IS NOT NULL
        OR EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=i.id AND h.ended_at IS NULL ${adjustment ? "AND (h.source_type<>'order_adjustment' OR i.seller_id<>p.seller_id)" : ''})))
    AND (SELECT COUNT(*) FROM shipping_jobs j WHERE j.order_id=o.id) IN (0,${sellerCount})
    AND NOT EXISTS(SELECT 1 FROM shipping_jobs j WHERE j.order_id=o.id GROUP BY j.seller_id HAVING COUNT(*)<>1)
    AND COALESCE((SELECT SUM(sp.cod_due_paisa) FROM shipping_jobs j JOIN shipping_parcels sp ON sp.shipping_job_id=j.id
      WHERE j.order_id=o.id),o.grand_total_paisa)=o.grand_total_paisa
    AND NOT EXISTS(SELECT 1 FROM shipping_jobs j LEFT JOIN shipping_parcels sp ON sp.shipping_job_id=j.id
      WHERE j.order_id=o.id AND (j.seller_id IS NULL OR NOT EXISTS(
          SELECT 1 FROM order_items oi WHERE oi.order_id=o.id AND oi.seller_id=j.seller_id)
        OR j.status<>'pickup_requested' OR j.tracking_code IS NOT NULL OR sp.method IS NOT NULL OR j.direction<>'outbound'
        OR j.label_reference IS NOT NULL OR j.carrier<>'manual' OR j.pickup_window_start IS NOT NULL OR j.pickup_window_end IS NOT NULL
        OR sp.version<>0 OR sp.operation_request_id IS NOT NULL OR sp.rider_user_id IS NOT NULL OR sp.courier_name IS NOT NULL
        OR sp.collected_paisa<>0 OR sp.remitted_paisa<>0 OR sp.cod_due_paisa IS NULL
        OR EXISTS(SELECT 1 FROM rider_otp_challenges otp WHERE otp.shipping_job_id=j.id)
        ${bookings ? 'OR EXISTS(SELECT 1 FROM ncm_bookings b WHERE b.job_id=j.id)' : ''}))`;
}
function details(address: NepalAddress): Details {
  return {
    locality: address.locality,
    ward: address.ward ?? '',
    landmark: address.landmark ?? '',
    postalCode: address.postalCode ?? '',
    phone: address.phone,
  };
}

async function prepare(
  db: D1Database,
  orderNumber: string,
  actor: ContactActor,
) {
  if (!actor?.userId || !actor.authSubject) throw unsupported();
  const eligible = await unstartedCodSql(db);
  const row = await db
    .prepare(
      `SELECT o.id AS orderId,p.id AS portionId,p.seller_id AS sellerId,
    o.shipping_address_json AS address,o.delivery_rate_snapshot_json AS pricing,
    o.customer_email AS email,o.customer_phone AS phone,${payableOrderTotalSql('o')} AS total,
    o.item_subtotal_paisa AS merchandisePaisa,o.promo_discount_paisa AS promoPaisa,
    o.referral_discount_paisa AS referralPaisa,o.wallet_credit_paisa AS creditPaisa,
    o.delivery_charge_paisa AS deliveryPaisa,o.buyer_platform_fee_paisa AS customerFeePaisa,
    ev.id AS previous,ev.created_at AS correctedAt,ev.case_revision AS revision
    ${from} LEFT JOIN order_response_events ev ON ev.id=(${latest})
    WHERE o.order_number=? AND HEX(o.order_number)=HEX(?) AND ${owner} AND ${eligible}`,
    )
    .bind(orderNumber, orderNumber, actor.userId, actor.authSubject)
    .first<Source>();
  if (!row) throw unsupported();
  const control = await readControl(db, 'deliveryChanges', row.sellerId);
  if (!control.enabled)
    throw new DeliveryChangeError(
      'Delivery corrections are paused. Contact support before pickup.',
    );
  // Recalculate only from the accepted district rate. Branch quotes, map
  // pins and addresses that might change a route need a fresh courier review.
  const pricing = readDeliveryPricingSnapshot(row.pricing, row.deliveryPaisa);
  if (pricing.kind !== 'current' || pricing.snapshot.storeCount !== 1)
    throw unsupported();
  const snapshot = JSON.parse(row.pricing);
  const address = JSON.parse(row.address) as NepalAddress;
  if (
    !address ||
    address.location ||
    snapshot.subsidy ||
    snapshot.unitAllocationPolicy ||
    snapshot.ncm ||
    snapshot.ncmDemo ||
    snapshot.district !== address.district ||
    !districtBelongsToProvince(address.district, address.province) ||
    checkoutFieldError('municipality', address.municipality) ||
    checkoutFieldError('recipientPhone', address.phone)
  )
    throw unsupported();
  const {
    merchandisePaisa,
    promoPaisa,
    referralPaisa,
    creditPaisa,
    customerFeePaisa,
  } = row;
  const revisedPaisa = calculateBenefitTotals({
    merchandisePaisa,
    promoPaisa,
    referralPaisa,
    creditPaisa,
    deliveryPaisa: pricing.snapshot.chargePaisa,
    customerFeePaisa,
  }).payablePaisa;
  if (revisedPaisa !== row.total) throw unsupported();
  const proof = await requireCheckoutContactProof(
    db,
    actor,
    row.email,
    row.phone,
  );
  const view: DeliveryChangeView = {
    sellerId: row.sellerId,
    version: await digestFormRequest([
      row,
      control.setting.revision,
      proof.phone,
    ]),
    current: details(address),
    municipality: address.municipality,
    district: address.district,
    verifiedPhone:
      normalizeNepalMobile(address.phone) === proof.phone ? null : proof.phone,
    correctedAt: row.correctedAt,
  };
  return { view, proof, control, row, eligible, address, revisedPaisa };
}

export async function readDeliveryChange(
  db: D1Database,
  orderNumber: string,
  actor: ContactActor,
) {
  try {
    return (await prepare(db, orderNumber, actor)).view;
  } catch (error) {
    // This optional task must never make the customer's order inaccessible.
    if (
      error instanceof DeliveryChangeError ||
      error instanceof ContactVerificationError ||
      error instanceof RangeError ||
      error instanceof SyntaxError
    )
      return null;
    throw error;
  }
}

function command(input: Record<string, unknown>) {
  const { action, sellerId, version, useVerifiedPhone, confirmation } = input;
  const allowed: string[] = [
    'action',
    'sellerId',
    'version',
    'useVerifiedPhone',
    ...fields,
  ];
  if (action === 'confirm') allowed.push('confirmation');
  if (
    (action !== 'review' && action !== 'confirm') ||
    Object.keys(input).some((key) => !allowed.includes(key)) ||
    typeof sellerId !== 'string' ||
    !sellerId ||
    sellerId.length > 191 ||
    typeof useVerifiedPhone !== 'boolean' ||
    typeof version !== 'string' ||
    !/^[0-9a-f]{64}$/.test(version) ||
    (action === 'confirm' &&
      (typeof confirmation !== 'string' ||
        !/^[0-9a-f]{64}$/.test(confirmation)))
  )
    throw invalid();
  const edit = {} as Record<(typeof fields)[number], string>;
  for (const field of fields) {
    const value = input[field];
    if (
      typeof value !== 'string' ||
      /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
    )
      throw invalid();
    const error = checkoutFieldError(field, value);
    if (error) throw new DeliveryChangeError(error, 400);
    edit[field] =
      field === 'ward' && value.trim() ? String(Number(value)) : value.trim();
  }
  return { sellerId, version, useVerifiedPhone, edit };
}

export async function changeDelivery(
  db: D1Database,
  orderNumber: string,
  actor: ContactActor,
  input: Record<string, unknown>,
): Promise<{ review: DeliveryReview } | { saved: true }> {
  const cmd = command(input);
  const key =
    'delivery-change:' +
    (await digestFormRequest([orderNumber, cmd.sellerId, cmd.version]));
  const digest = await digestFormRequest([actor.userId, orderNumber, cmd]);
  if (input.action === 'confirm' && input.confirmation !== digest)
    throw changed();
  // An exact retry may follow dispatch, a control pause or another correction.
  // It cannot grant access to any details or restore a previous destination.
  async function replay() {
    const saved = await db
      .prepare(
        `SELECT e.note FROM order_response_events e JOIN orders o ON o.id=e.order_id
      WHERE e.source_key=? AND e.actor_id=? AND HEX(o.order_number)=HEX(?) AND ${owner}`,
      )
      .bind(key, actor.userId, orderNumber, actor.userId, actor.authSubject)
      .first<{ note: string }>();
    return saved && JSON.parse(saved.note).digest === digest;
  }
  if (input.action === 'confirm' && (await replay())) return { saved: true };
  const { row, proof, view, address, eligible, control, revisedPaisa } =
    await prepare(db, orderNumber, actor);
  if (cmd.sellerId !== row.sellerId || cmd.version !== view.version)
    throw changed();
  if (cmd.useVerifiedPhone && !view.verifiedPhone) throw invalid();
  const next: NepalAddress = {
    ...address,
    ...cmd.edit,
    phone: cmd.useVerifiedPhone ? proof.phone : address.phone,
  };
  for (const field of ['ward', 'landmark', 'postalCode'] as const)
    if (!next[field]) delete next[field];
  const amended = details(next);
  const modified = [...fields, 'phone' as const].filter(
    (field) => amended[field] !== view.current[field],
  );
  if (!modified.length)
    throw new DeliveryChangeError(
      'Change at least one delivery detail first.',
      400,
    );
  if (input.action === 'review')
    return {
      review: {
        next: amended,
        originalPaisa: row.total,
        revisedPaisa,
        deliveryPaisa: row.deliveryPaisa,
        confirmation: digest,
      },
    };
  const clock = checkoutCommitClock(db);
  const ids = (
    await db
      .prepare('SELECT id FROM order_items WHERE order_id=? ORDER BY id')
      .bind(row.orderId)
      .all<{ id: string }>()
  ).results.map((i) => i.id);
  try {
    await db.batch([
      db
        .prepare('UPDATE orders SET updated_at=updated_at WHERE id=?')
        .bind(row.orderId),
      ...checkoutContactGuards(db, proof),
      ...offerGuard(
        db,
        `EXISTS(SELECT 1 ${from} WHERE o.id=? AND p.id=? AND p.seller_id=?
        AND ${owner} AND ${eligible} AND COALESCE((${latest}),'')=?
        AND HEX(o.shipping_address_json)=HEX(?) AND HEX(o.delivery_rate_snapshot_json)=HEX(?)
        AND HEX(o.customer_email)=HEX(?) AND HEX(o.customer_phone)=HEX(?)
        AND o.item_subtotal_paisa=? AND o.promo_discount_paisa=? AND o.referral_discount_paisa=?
        AND o.delivery_charge_paisa=? AND o.buyer_platform_fee_paisa=? AND o.grand_total_paisa=?
        AND (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id=o.id)=?)`,
        [
          row.orderId,
          row.portionId,
          row.sellerId,
          actor.userId,
          actor.authSubject,
          row.previous ?? '',
          row.address,
          row.pricing,
          row.email,
          row.phone,
          row.merchandisePaisa,
          row.promoPaisa,
          row.referralPaisa,
          row.deliveryPaisa,
          row.customerFeePaisa,
          revisedPaisa,
          ids.length,
        ],
      ),
      db
        .prepare(
          `UPDATE orders SET shipping_address_json=?,updated_at=${clock} WHERE id=?`,
        )
        .bind(JSON.stringify(next), row.orderId),
      // Keep the checkout documents and address book intact. Store only field
      // names in the shared history, never the recipient's phone or address.
      db
        .prepare(
          `INSERT INTO order_response_events
        (id,portion_id,order_id,kind,scope_json,source_key,actor_id,note,created_at,case_state,case_revision)
        VALUES(?,?,?,'followup',?,?,?,?,${clock},'delivery_corrected',?)`,
        )
        .bind(
          crypto.randomUUID(),
          row.portionId,
          row.orderId,
          JSON.stringify(ids),
          key,
          actor.userId,
          JSON.stringify({
            modified,
            originalPaisa: row.total,
            revisedPaisa,
            digest,
          }),
          (row.revision ?? 0) + 1,
        ),
      ...control.guards(),
    ]);
  } catch (error) {
    if (await replay()) return { saved: true };
    if (/guard|constraint|duplicate|conflict/i.test(String(error)))
      throw changed();
    throw error;
  }
  return { saved: true };
}
