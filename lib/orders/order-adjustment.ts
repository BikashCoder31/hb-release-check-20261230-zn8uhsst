/**
 * One released, single-line cash parcel can be replaced before work begins.
 * The per-shop Control Centre rule and its orders prerequisite must both
 * allow preview, request, shop approval and buyer confirmation. The original
 * order keeps its stock while waiting. Only a fresh, fully priced checkout
 * and full cancellation of the chosen parcel in one transaction can move that reservation.
 *
 * The buyer and shop share one reply window measured from the initial
 * request. A changed policy invalidates unsent previews. Existing requests
 * keep their own deadline, including legacy requests without responseHours.
 * A pause still permits withdrawal, decline, automatic expiry and retries
 * of saved commands. The order response worker releases overdue holds.
 * Staff can decline or inspect history, but cannot approve for either party.
 */
import { payableOrderTotalSql } from '../db/repositories/platform-service-fee';
import { checkoutContactGuards } from '../auth/contact-verification';
import { readCartLimits } from '../cart/limits';
import { hashOpaqueToken } from '../cart/session';
import {
  cancelSelectedParcels,
  cancellationPreview,
} from '../cancellation/repository';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { readControl } from '../control-centre/access';
import {
  CheckoutConflictError,
  CheckoutUnavailableError,
  placeCustomerReplacement,
} from '../db/repositories/orders';
import { ReviewedCheckoutChangedError } from '../checkout/reviewed-quote';
import { staffMutationGuard } from '../db/repositories/staff-mutation-guard';
import { digestFormRequest } from '../forms/client-submission';
import { validateSellerFormSubmission } from '../forms/submission';
import { checkoutBankAccount } from '../checkout/payment-capabilities';
import { offerGuard } from '../products/offer-support';
import { captureOrderOfferSnapshot } from '../products/offer-order-contract';
import {
  authority,
  latestPackingEventSql,
  type PackingActor,
} from './packing-change';
import { unstartedCodSql } from './delivery-change';
import {
  AdjustmentError,
  changedQuote,
  withAdjustmentQuote,
  type OriginalLine,
  type AdjustmentQuote,
  type AdjustmentMethod,
} from './adjustment-quote';

import { ncmRateCheckout } from '../delivery/ncm-checkout';
import { ncmDemoCheckout } from '../shipping/ncm-demo-checkout';

export const externalAdjustmentCourier = (runtime: unknown) =>
  Boolean(ncmRateCheckout(runtime) || ncmDemoCheckout(runtime));

type Actor = PackingActor;
type Action = 'ask' | 'offer' | 'decline' | 'withdraw' | 'confirm' | 'expire';
type Source = OriginalLine & {
  portion: string;
  eligible: number;
  cancelled: number;
  stage: string;
  now: number;
  action: Action | null;
  event: string | null;
  revision: number | null;
  note: string | null;
  expires: number | null;
  sellerOwner: string;
};
type Note = {
  request: string;
  quote: AdjustmentQuote;
  digest: string;
  replacement?: string;
};
export type AdjustmentView = {
  sellerId: string;
  previousId: string | null;
  action: Action | null;
  expires: number | null;
  blocked: string | null;
  name: string;
  originalQuantity: number;
  quantityLimit?: number;
  originalTotal?: number;
  originalSubtotal?: number;
  originalDelivery?: number;
  originalFee?: number;
  quote?: Partial<AdjustmentQuote> & Pick<AdjustmentQuote, 'quantity' | 'unit'>;
  replacement?: string;
  bank: boolean;
  responseHours?: number;
  staffHistory?: { action: Action; at: number }[];
  mixed?: boolean;
  staffReplacementId?: string;
  cancelledSeparately?: boolean;
};
const latest = `SELECT e.id FROM order_response_events e WHERE e.portion_id=p.id AND e.order_id=p.order_id AND e.kind='followup'
  AND e.case_id IS NULL AND e.source_key LIKE 'order-adjustment:%' ORDER BY e.case_revision DESC LIMIT 1`;
const from = `FROM order_response_portions p JOIN seller_profiles s ON s.id=p.seller_id JOIN orders o ON o.id=p.order_id
  JOIN users buyer ON buyer.id=o.customer_id JOIN order_items line ON line.order_id=o.id AND line.seller_id=s.id
  LEFT JOIN order_item_offer_snapshots snap ON snap.order_item_id=line.id
  LEFT JOIN order_response_events ev ON ev.id=(${latest})`;
const single = `p.operator_mode='seller' AND (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id=o.id AND oi.seller_id=p.seller_id)=1`;
const active = (action: Action | null) =>
  action === 'ask' || action === 'offer';
const unavailable = () =>
  new AdjustmentError(
    'This parcel is no longer available for changes. Open the order again or ask for help.',
  );
const sourceKey = async (portion: string, previous: string | null) =>
  'order-adjustment:' + (await digestFormRequest([portion, previous]));
const waiting =
  'The order or request changed. Refresh the page to see the latest answer.';
const paused =
  'New orders or quantity changes are paused. Keep the original order or ask for help.';
const quantityLimitMessage = (limit: number) =>
  `The limit is ${limit} per item for a new order.`;

async function read(
  db: D1Database,
  orderNumber: string,
  actor: Actor,
  sellerId?: string,
) {
  if (actor.role === 'customer' && !actor.customer) return null;
  const auth = authority(actor);
  const eligible = `${await unstartedCodSql(db, true)} AND o.promo_discount_paisa=0 AND o.referral_discount_paisa=0
  AND o.seller_discount_paisa=0 AND line.made_to_order_snapshot=0 AND o.tax_total_paisa=0
  AND NOT EXISTS(SELECT 1 FROM order_response_events old WHERE old.id=(${latestPackingEventSql}) AND old.case_state IN ('ask','offer','confirm'))
  AND (ev.case_state IS NULL OR ev.case_state<>'offer' OR ev.actor_id=s.user_id)
  AND NOT EXISTS(SELECT 1 FROM order_response_cases oc WHERE oc.portion_id=p.id AND oc.state<>'resolved')
  AND NOT EXISTS(SELECT 1 FROM order_cancellation_reviews c WHERE c.order_id=o.id AND c.status='pending')`;
  const row = await db
    .prepare(
      `SELECT p.id AS portion,o.order_number AS orderNumber,o.id AS orderId,p.seller_id AS sellerId,o.status AS stage,
    s.user_id AS sellerOwner,line.id AS itemId,line.product_id AS productId,line.sku_snapshot AS sku,line.product_name_snapshot AS name,
    (SELECT COUNT(DISTINCT oi.seller_id) FROM order_items oi WHERE oi.order_id=o.id) AS shopCount,
    line.quantity AS originalQuantity,snap.snapshot_json AS snapshot,o.grand_total_paisa AS originalTotal,
    o.item_subtotal_paisa AS originalSubtotal,o.delivery_charge_paisa AS originalDelivery,o.buyer_platform_fee_paisa AS originalFee,
    o.shipping_address_json AS addressJson,o.delivery_rate_snapshot_json AS rates,o.customer_id AS buyerId,
    buyer.auth_subject AS subject,o.customer_email AS email,o.customer_phone AS phone,o.locale,
    ev.id AS event,ev.case_state AS action,ev.case_revision AS revision,ev.note,ev.expires_at AS expires,
    ${checkoutCommitClock(db)} AS now,CASE WHEN o.status='cancelled' OR line.fulfillment_status='cancelled' THEN 1 ELSE 0 END AS cancelled,
    CASE WHEN ${eligible} THEN 1 ELSE 0 END AS eligible
    ${from} WHERE ${single} AND o.order_number=? AND HEX(o.order_number)=HEX(?) AND ${auth.sql}
    ${sellerId ? 'AND p.seller_id=?' : ''} ORDER BY CASE WHEN ev.case_state IN ('ask','offer') THEN 0 WHEN ev.id IS NOT NULL THEN 1 ELSE 2 END,p.seller_id`,
    )
    .bind(
      orderNumber,
      orderNumber,
      ...auth.values,
      ...(sellerId ? [sellerId] : []),
    )
    .all<Source>();
  return row.results.map((row) => ({
    row,
    saved: row.note ? (JSON.parse(row.note) as Note) : null,
    auth,
    eligible,
  }));
}

export async function readOrderAdjustment(
  db: D1Database,
  orderNumber: string,
  actor: Actor,
  externalCourier = false,
): Promise<AdjustmentView | null> {
  return (
    (await readOrderAdjustments(db, orderNumber, actor, externalCourier))[0] ??
    null
  );
}

export async function readOrderAdjustments(
  db: D1Database,
  orderNumber: string,
  actor: Actor,
  externalCourier = false,
) {
  const rows = await read(db, orderNumber, actor);
  const views = await Promise.all(
    rows?.length
      ? rows.map((result) =>
          adjustmentView(db, orderNumber, actor, externalCourier, result),
        )
      : [adjustmentView(db, orderNumber, actor, externalCourier, null)],
  );
  return views.filter((view): view is AdjustmentView => view !== null);
}

async function adjustmentView(
  db: D1Database,
  orderNumber: string,
  actor: Actor,
  externalCourier: boolean,
  result: NonNullable<Awaited<ReturnType<typeof read>>>[number] | null,
): Promise<AdjustmentView | null> {
  if (!result) {
    // Prepaid orders can be awaiting payment and have no released portion yet.
    // Keep their existing instructions and explain why replacement is unavailable.
    if (actor.role !== 'customer' || !actor.customer) return null;
    const auth = authority(actor);
    const prepaid = await db
      .prepare(
        `SELECT line.seller_id AS sellerId,line.product_name_snapshot AS name,
      line.quantity AS originalQuantity FROM orders o JOIN order_items line ON line.order_id=o.id
      WHERE o.order_number=? AND HEX(o.order_number)=HEX(?) AND o.payment_mode='prepaid'
      AND o.status IN ('placed','pending_payment','confirmed','packing') AND ${auth.sql}
      AND (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id=o.id)=1`,
      )
      .bind(orderNumber, orderNumber, ...auth.values)
      .first<{ sellerId: string; name: string; originalQuantity: number }>();
    if (
      !prepaid ||
      !(await readControl(db, 'orderAdjustments', prepaid.sellerId)).enabled
    )
      return null;
    return {
      ...prepaid,
      previousId: null,
      action: null,
      expires: null,
      bank: false,
      blocked:
        'Keep the payment instructions for this order. Ask support before changing a prepaid order or sending more money.',
    };
  }
  const { row, saved } = result,
    customer = actor.role === 'customer';
  const open = active(row.action) && !row.cancelled;
  // Staff can still resolve an open hold during a pause, and can trace
  // a decision later without exposing the buyer's receipt link to the shop.
  const staffHistory =
    actor.role === 'staff' && row.event
      ? (
          await db
            .prepare(
              `SELECT case_state AS action,created_at AS at FROM order_response_events
       WHERE portion_id=? AND order_id=? AND kind='followup' AND case_id IS NULL
         AND source_key LIKE 'order-adjustment:%' ORDER BY case_revision DESC LIMIT 20`,
            )
            .bind(row.portion, row.orderId)
            .all<{ action: Action; at: number }>()
        ).results
      : undefined;
  if (!customer && !open && !staffHistory) return null;
  if (row.cancelled && !saved?.replacement && !staffHistory) return null;
  if (
    !staffHistory &&
    !saved?.replacement &&
    !['confirmed', 'packing'].includes(row.stage)
  )
    return null;
  const allowed = await readControl(
    db,
    'orderAdjustments',
    row.sellerId,
    row.now,
  );
  const enabled =
    allowed.enabled &&
    (row.shopCount === 1 || allowed.setting.rule.allowMultiShop);
  if (!enabled && !row.event) return null;
  const staffReplacement =
    staffHistory && saved?.replacement
      ? await db
          .prepare(
            'SELECT id FROM orders WHERE order_number=? AND HEX(order_number)=HEX(?) AND customer_id=?',
          )
          .bind(saved.replacement, saved.replacement, row.buyerId)
          .first<{ id: string }>()
      : null;
  const transferUnavailable =
    open &&
    saved?.quote.method === 'manual_bank' &&
    !(await checkoutBankAccount(db, row.now));
  const pricing = row.rates ? JSON.parse(row.rates) : null;
  const specialDelivery =
    !pricing ||
    pricing.subsidy ||
    pricing.unitAllocationPolicy ||
    pricing.ncm ||
    pricing.ncmDemo;
  let blocked = saved?.replacement
    ? null
    : !enabled
      ? paused
      : transferUnavailable
        ? 'Bank transfer is unavailable. Keep the original order or ask support.'
        : !row.eligible || externalCourier || specialDelivery
          ? 'Only an unpaid cash parcel with one standard item can be replaced before packing. For paid orders or special delivery, ask support.'
          : open && (!row.expires || row.expires <= row.now)
            ? 'Time is up. The original order stays in place.'
            : null;
  const quantityLimit =
    !blocked && !saved?.replacement && (customer || open)
      ? (await readCartLimits(db, row.now)).limits.itemQuantity
      : undefined;
  const bank =
    customer &&
    row.shopCount === 1 &&
    !open &&
    !blocked &&
    !row.cancelled &&
    !!(await checkoutBankAccount(db, row.now));
  if (quantityLimit && open && saved && saved.quote.quantity > quantityLimit)
    blocked =
      quantityLimitMessage(quantityLimit) +
      ' Keep the original order or ask for help.';
  if (quantityLimit === 1 && !open && row.originalQuantity === 1 && !bank)
    blocked =
      quantityLimitMessage(1) +
      ' You already ordered one. You can keep this order or ask for help.';
  const choice = row.snapshot
    ? captureOrderOfferSnapshot(JSON.parse(row.snapshot)).selection.map(
        (entry) => entry.value,
      )
    : [];
  return {
    sellerId: row.sellerId,
    name: [row.name, ...choice].join(' · '),
    mixed: row.shopCount > 1,
    previousId: row.event,
    action: row.action,
    expires: open ? row.expires : null,
    blocked,
    quantityLimit,
    originalQuantity: row.originalQuantity,
    ...(staffHistory
      ? {
          staffHistory,
          cancelledSeparately: !!row.cancelled && !saved?.replacement,
          ...(staffReplacement
            ? {
                replacement: saved?.replacement,
                staffReplacementId: staffReplacement.id,
              }
            : {}),
        }
      : {}),
    responseHours: open
      ? (saved?.quote.responseHours ?? 24)
      : (allowed.setting.rule.responseHours ?? 24),
    ...(customer
      ? {
          originalTotal: row.originalTotal,
          originalSubtotal: row.originalSubtotal,
          originalDelivery: row.originalDelivery,
          originalFee: row.originalFee,
          replacement: saved?.replacement,
        }
      : {}),
    ...(saved
      ? {
          quote: customer
            ? saved.quote
            : {
                quantity: saved.quote.quantity,
                unit: saved.quote.unit,
                method: saved.quote.method,
              },
        }
      : {}),
    bank,
  };
}

function parse(actor: Actor, input: Record<string, unknown>) {
  const { action, previousId, sellerId, stamp, method, quantity, accepted } =
    input;
  const allowed =
    actor.role === 'customer'
      ? ['preview', 'ask', 'confirm', 'withdraw']
      : actor.role === 'seller'
        ? ['offer', 'decline']
        : ['decline'];
  const draft = action === 'preview' || action === 'ask';
  const fields = [
    'action',
    'previousId',
    'sellerId',
    ...(draft ? ['method', 'quantity'] : []),
    ...(action === 'ask' || action === 'confirm' ? ['stamp'] : []),
    ...(action === 'confirm' ? ['accepted'] : []),
  ];
  if (
    typeof action !== 'string' ||
    !allowed.includes(action) ||
    Object.keys(input).some((k) => !fields.includes(k)) ||
    (previousId !== null &&
      (typeof previousId !== 'string' ||
        !previousId ||
        previousId.length > 191)) ||
    typeof sellerId !== 'string' ||
    !sellerId ||
    sellerId.length > 191 ||
    (draft &&
      (!Number.isSafeInteger(quantity) ||
        !['cod', 'manual_bank'].includes(String(method)) ||
        typeof method !== 'string')) ||
    (fields.includes('stamp') &&
      (typeof stamp !== 'string' || !/^[0-9a-f]{64}$/.test(stamp))) ||
    (action === 'confirm' && accepted !== true)
  )
    throw new AdjustmentError(
      'Check the quantity, payment and terms before continuing.',
      400,
    );
  return {
    action: action as Exclude<Action, 'expire'> | 'preview',
    previousId,
    sellerId,
    quantity: quantity as number,
    method: method as AdjustmentMethod,
    stamp,
    accepted,
  };
}

export async function changeOrderAdjustment(
  db: D1Database,
  orderNumber: string,
  actor: Actor,
  input: Record<string, unknown>,
  externalCourier = false,
): Promise<{ quote?: AdjustmentQuote; replacement?: string }> {
  const cmd = parse(actor, input),
    result = (await read(db, orderNumber, actor, cmd.sellerId))?.[0];
  if (!result || cmd.sellerId !== result.row.sellerId) throw unavailable();
  const { row, saved, auth, eligible } = result;
  const staff =
    actor.role === 'staff'
      ? await staffMutationGuard(
          db,
          actor.id,
          'order.manage',
          AdjustmentError,
          'super_admin',
        )
      : null;
  const key = await sourceKey(row.portion, cmd.previousId),
    digest = await digestFormRequest([actor.role, auth.actorId, cmd]);
  async function replay() {
    const prior = await db
      .prepare(
        `SELECT history.note FROM order_response_events history JOIN orders o ON o.id=history.order_id
     JOIN seller_profiles s ON s.id=? WHERE history.source_key=? AND history.order_id=? AND history.portion_id=? AND ${auth.sql}`,
      )
      .bind(row.sellerId, key, row.orderId, row.portion, ...auth.values)
      .first<{ note: string }>();
    if (!prior) return null;
    const held = JSON.parse(prior.note) as Note;
    return held.digest === digest
      ? held.replacement
        ? { replacement: held.replacement }
        : {}
      : null;
  }
  const retry = await replay();
  if (retry) return retry;
  const first = cmd.action === 'preview' || cmd.action === 'ask',
    release = cmd.action === 'withdraw' || cmd.action === 'decline';
  if (
    row.event !== cmd.previousId ||
    row.cancelled ||
    (first
      ? active(row.action) || row.action === 'confirm'
      : cmd.action === 'offer'
        ? row.action !== 'ask'
        : cmd.action === 'confirm'
          ? row.action !== 'offer'
          : !active(row.action))
  )
    throw new AdjustmentError(waiting);
  const control = release
    ? null
    : await readControl(db, 'orderAdjustments', row.sellerId, row.now);
  if (
    control &&
    (!control.enabled ||
      (row.shopCount > 1 && !control.setting.rule.allowMultiShop))
  )
    throw new AdjustmentError(paused);
  if (
    !release &&
    (!row.eligible ||
      externalCourier ||
      (!first && (!row.expires || row.now >= row.expires)))
  )
    throw unavailable();
  const responseHours = first
    ? (control!.setting.rule.responseHours ?? 24)
    : saved?.quote.responseHours;
  if (
    first &&
    (!Number.isInteger(responseHours) ||
      responseHours! < 1 ||
      responseHours! > 24)
  )
    throw new AdjustmentError('Ask Super Admin to check the reply time.');
  const id = crypto.randomUUID(),
    request = first ? id : saved!.request,
    clock = checkoutCommitClock(db);
  const guard = `EXISTS(SELECT 1 ${from} WHERE ${single} AND p.id=? AND o.id=? AND p.seller_id=? AND line.id=?
     AND ${auth.sql} AND COALESCE(ev.id,'')=? AND o.status<>'cancelled' AND s.user_id=?
     ${
       release
         ? ''
         : `AND ${eligible} AND o.grand_total_paisa=? AND HEX(o.shipping_address_json)=HEX(?)
       AND HEX(o.delivery_rate_snapshot_json)=HEX(?) AND line.quantity=? AND line.product_id=?
       AND HEX(COALESCE(snap.snapshot_json,''))=HEX(?) AND HEX(buyer.auth_subject)=HEX(?) AND HEX(o.customer_email)=HEX(?) AND HEX(o.customer_phone)=HEX(?)`
     }
     AND ${first ? 'NOT ' : ''}EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.order_item_id=line.id
       AND h.source_type='order_adjustment' AND h.ended_at IS NULL ${first ? '' : 'AND h.source_id=?'}
       ${first || release ? '' : `AND h.review_due_at>${clock} AND ev.expires_at>${clock}`}))`;
  const before = [
    db
      .prepare('UPDATE orders SET updated_at=updated_at WHERE id=?')
      .bind(row.orderId),
    ...(staff?.statements ?? []),
    ...offerGuard(db, guard, [
      row.portion,
      row.orderId,
      row.sellerId,
      row.itemId,
      ...auth.values,
      row.event ?? '',
      row.sellerOwner,
      ...(release
        ? []
        : [
            row.originalTotal,
            row.addressJson,
            row.rates,
            row.originalQuantity,
            row.productId,
            row.snapshot ?? '',
            row.subject,
            row.email,
            row.phone,
          ]),
      ...(first ? [] : [request]),
    ]),
  ];
  const event = (quote: AdjustmentQuote, replacement?: string) =>
    db
      .prepare(
        `INSERT INTO order_response_events
   (id,portion_id,order_id,kind,scope_json,source_key,actor_id,note,created_at,case_state,case_revision,expires_at)
   VALUES(?,?,?,'followup',?,?,?,?,${clock},?,?,${first ? clock + '+?' : '?'})`,
      )
      .bind(
        id,
        row.portion,
        row.orderId,
        JSON.stringify([row.itemId]),
        key,
        auth.actorId,
        JSON.stringify({ request, quote, digest, replacement }),
        cmd.action,
        (row.revision ?? 0) + 1,
        first ? responseHours! * 3600000 : row.expires,
      );
  try {
    if (release) {
      await db.batch([
        ...before,
        event(saved!.quote),
        db
          .prepare(
            `UPDATE order_fulfillment_holds SET ended_at=${clock},ended_by=?,
        release_reason='Original order kept.',revision=revision+1 WHERE source_type='order_adjustment' AND source_id=? AND ended_at IS NULL`,
          )
          .bind(auth.actorId, request),
      ]);
      return {};
    }
    // A request can hold packing before checkout runs. Check the same limit
    // now and again when saving the hold, shop reply or replacement.
    const cart = await readCartLimits(db, row.now);
    const quantity = first ? cmd.quantity : saved!.quote.quantity;
    if (quantity > cart.limits.itemQuantity)
      throw new AdjustmentError(
        quantityLimitMessage(cart.limits.itemQuantity) +
          ' Refresh the order to see your choices.',
      );
    return await withAdjustmentQuote(
      db,
      row,
      quantity,
      first ? cmd.method : saved!.quote.method,
      responseHours,
      async (prepared) => {
        const { summary, proof, now } = prepared;
        if (cmd.action === 'preview') return { quote: summary };
        if (
          (!first && saved!.quote.stamp !== summary.stamp) ||
          ((cmd.action === 'ask' || cmd.action === 'confirm') &&
            cmd.stamp !== summary.stamp)
        )
          throw changedQuote();
        const deadline = first
          ? []
          : offerGuard(db, `${clock}<?`, [row.expires]);
        const finish = [...deadline, ...control!.guards(), ...cart.guards()];
        before.push(...checkoutContactGuards(db, proof));
        if (cmd.action !== 'confirm') {
          // Native checkout revalidates price, payment and stock on final
          // confirmation. Requests and shop replies also recheck availability
          // when their own transaction acquires the order lock.
          const steps = [...before, ...prepared.guards(), event(summary)];
          if (first)
            steps.push(
              db
                .prepare(
                  `INSERT INTO order_fulfillment_holds
        (id,order_item_id,reason,source_type,source_id,imposed_by,prevents_preparation,prevents_handoff,started_at,review_due_at)
        SELECT ?,?,'customer_clarification','order_adjustment',id,actor_id,1,1,created_at,expires_at FROM order_response_events WHERE id=?`,
                )
                .bind(crypto.randomUUID(), row.itemId, id),
            );
          await db.batch([...steps, ...finish]);
          return {};
        }
        const access = { orderNumber, customerId: row.buyerId };
        const cancellation = await cancellationPreview(db, access, [
          row.sellerId,
        ]);
        if (
          cancellation.reviewRequired ||
          cancellation.executionBlocked ||
          cancellation.next.total !== (summary.retained?.total ?? 0) ||
          (row.shopCount > 1 &&
            cancellation.fingerprint !== prepared.partialFingerprint) ||
          cancellation.order.id !== row.orderId
        )
          throw unavailable();
        const cancelId = crypto.randomUUID();
        const [checkoutForm, cancelForm, receiptHash] = await Promise.all([
          validateSellerFormSubmission(
            db,
            'commerce.checkout',
            prepared.checkoutVersion,
            [],
            prepared.input.idempotencyKey,
          ),
          validateSellerFormSubmission(
            db,
            'commerce.order-cancellation',
            prepared.cancellationVersion,
            [],
            cancelId,
          ),
          hashOpaqueToken(crypto.randomUUID()),
        ]);
        let number: string | undefined;
        await cancelSelectedParcels(db, access, {
          sellerIds: [row.sellerId],
          fingerprint: cancellation.fingerprint,
          requestId: cancelId,
          now,
          note: 'Buyer confirmed a new order after the shop agreed to the change.',
          form: {
            formId: 'commerce.order-cancellation',
            requestId: cancelId,
            versionId: cancelForm.versionId,
            answers: cancelForm.answers,
          },
          replacement: {
            orderId: row.orderId,
            retainedPaisa: summary.retained?.total,
            async commit(statements) {
              const placed = await placeCustomerReplacement(
                db,
                prepared.hash,
                receiptHash,
                prepared.input,
                now,
                row.buyerId,
                checkoutForm,
                {
                  originalOrderId: row.orderId,
                  before,
                  after(next) {
                    if (
                      next.totalPaisa !== summary.total ||
                      next.accountVersionId !== prepared.accountVersionId
                    )
                      throw changedQuote();
                    return [
                      ...statements,
                      event(summary, next.number),
                      ...offerGuard(
                        db,
                        `EXISTS(SELECT 1 FROM orders old JOIN orders fresh ON fresh.customer_id=old.customer_id
               JOIN payments oldpay ON oldpay.order_id=old.id JOIN payments newpay ON newpay.order_id=fresh.id
               WHERE old.id=? AND old.status=? AND oldpay.status=? AND oldpay.amount_paisa=? AND ${payableOrderTotalSql('old')}=?
                 AND NOT EXISTS(SELECT 1 FROM order_items oi WHERE oi.order_id=old.id AND
                   oi.fulfillment_status<>CASE WHEN oi.seller_id=? THEN 'cancelled' ELSE 'confirmed' END)
                 AND fresh.id=? AND fresh.grand_total_paisa=? AND newpay.amount_paisa=? AND newpay.status='pending'
                 AND newpay.provider=? AND fresh.status=? AND fresh.payment_status=?
                 AND NOT EXISTS(SELECT 1 FROM order_fulfillment_holds h WHERE h.source_type='order_adjustment' AND h.source_id=? AND h.ended_at IS NULL))`,
                        [
                          row.orderId,
                          summary.retained ? 'confirmed' : 'cancelled',
                          summary.retained ? 'pending' : 'cancelled',
                          summary.retained?.total ?? 0,
                          summary.retained?.total ?? 0,
                          row.sellerId,
                          next.id,
                          summary.total,
                          summary.total,
                          summary.method === 'cod'
                            ? 'manual_cod'
                            : 'manual_bank',
                          summary.method === 'cod' ? 'confirmed' : 'placed',
                          summary.method === 'cod' ? 'pending' : 'unpaid',
                          request,
                        ],
                      ),
                      ...finish,
                    ];
                  },
                },
              );
              number = placed.orderNumber;
            },
          },
        });
        if (!number) throw unavailable();
        return { replacement: number };
      },
    );
  } catch (error) {
    const previous = await replay();
    if (previous) return previous;
    if (error instanceof AdjustmentError) throw error;
    if (
      error instanceof ReviewedCheckoutChangedError ||
      error instanceof CheckoutConflictError
    )
      throw changedQuote();
    if (error instanceof CheckoutUnavailableError)
      throw new AdjustmentError(
        'This new order is unavailable. Keep the original order or ask support.',
      );
    if (/guard|constraint|conflict|duplicate/i.test(String(error)))
      throw new AdjustmentError(waiting);
    throw error;
  }
}

export async function adjustmentInbox(db: D1Database, actor: Actor) {
  if (actor.role === 'customer' && !actor.customer) return [];
  const auth = authority(actor);
  return (
    await db
      .prepare(
        `SELECT p.order_id AS orderId,p.seller_id AS sellerId,o.order_number AS orderNumber,
   line.seller_name_snapshot AS sellerName,ev.case_state AS action,h.started_at AS startedAt ${from}
   JOIN order_fulfillment_holds h ON h.order_item_id=line.id AND h.source_type='order_adjustment' AND h.ended_at IS NULL
   WHERE ${single} AND ${auth.sql} AND o.status<>'cancelled' AND ev.case_state IN ('ask','offer')
   ORDER BY h.started_at,p.order_id LIMIT 50`,
      )
      .bind(...auth.values)
      .all<{
        orderId: string;
        sellerId: string;
        orderNumber: string;
        sellerName: string;
        action: 'ask' | 'offer';
        startedAt: number;
      }>()
  ).results;
}

// The original order keeps its reservation. A request is never a second
// reservation. Expiry and a human decision compete for the same successor.
export async function expireOrderAdjustments(
  db: D1Database,
  limit: number,
  scope?: { orderId: string; portionId: string },
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new RangeError('Choose a bounded batch.');
  const clock = checkoutCommitClock(db);
  const due = (
    await db
      .prepare(
        `SELECT p.id AS portion,p.order_id AS orderId,h.source_id AS request,ev.id,ev.note,
   ev.scope_json AS scope,ev.case_revision AS revision FROM order_fulfillment_holds h
   JOIN order_response_events first_event ON first_event.id=h.source_id
   JOIN order_response_portions p ON p.id=first_event.portion_id
   JOIN order_response_events ev ON ev.id=(${latest})
   WHERE h.source_type='order_adjustment' AND h.ended_at IS NULL AND h.review_due_at<=${clock}
     AND ev.case_state IN ('ask','offer') ${scope ? 'AND p.id=? AND p.order_id=?' : ''}
   ORDER BY h.review_due_at,p.id LIMIT ?`,
      )
      .bind(...(scope ? [scope.portionId, scope.orderId] : []), limit)
      .all<{
        portion: string;
        orderId: string;
        request: string;
        id: string;
        note: string;
        scope: string;
        revision: number;
      }>()
  ).results;
  for (const row of due) {
    const saved = JSON.parse(row.note) as Note;
    if (saved.request !== row.request) continue;
    const key = await sourceKey(row.portion, row.id);
    try {
      await db.batch([
        db
          .prepare('UPDATE orders SET updated_at=updated_at WHERE id=?')
          .bind(row.orderId),
        ...offerGuard(
          db,
          `EXISTS(SELECT 1 FROM order_response_portions p WHERE p.id=? AND p.order_id=? AND (${latest})=?)
         AND EXISTS(SELECT 1 FROM order_fulfillment_holds WHERE source_type='order_adjustment' AND source_id=?
           AND ended_at IS NULL AND review_due_at<=${clock})`,
          [row.portion, row.orderId, row.id, row.request],
        ),
        db
          .prepare(
            `INSERT INTO order_response_events (id,portion_id,order_id,kind,scope_json,source_key,note,created_at,case_state,case_revision)
         VALUES(?,?,?,'followup',?,?,?,${clock},'expire',?)`,
          )
          .bind(
            crypto.randomUUID(),
            row.portion,
            row.orderId,
            row.scope,
            key,
            JSON.stringify({ request: row.request, quote: saved.quote }),
            row.revision + 1,
          ),
        db
          .prepare(
            `UPDATE order_fulfillment_holds SET ended_at=${clock},release_reason='Order change expired.',revision=revision+1
         WHERE source_type='order_adjustment' AND source_id=? AND ended_at IS NULL`,
          )
          .bind(row.request),
      ]);
    } catch (error) {
      if (
        await db
          .prepare('SELECT 1 FROM order_response_events WHERE source_key=?')
          .bind(key)
          .first()
      )
        continue;
      if (
        !(await db
          .prepare(
            "SELECT 1 FROM order_fulfillment_holds WHERE source_type='order_adjustment' AND source_id=? AND ended_at IS NULL",
          )
          .bind(row.request)
          .first())
      )
        continue;
      throw error;
    }
  }
}
