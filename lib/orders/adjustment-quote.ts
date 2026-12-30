import { cancellationPreview } from '../cancellation/repository';
import { requireCheckoutContactProof } from '../auth/contact-verification';
import { offerGuard } from '../products/offer-support';
import { prepareReplacementOption } from '../cart/offer-cart';
import { hashOpaqueToken } from '../cart/session';
import { MAX_ITEM_QUANTITY } from '../cart/storage';
import { readDeliveryPricingSnapshot } from '../checkout/delivery-rates';
import { readCheckoutPaymentCapabilities } from '../checkout/payment-capabilities';
import { getCheckoutPolicyContext } from '../checkout/policy-context';
import { purchaseWindows } from '../returns/purchase-windows';
import type { ReviewedCheckoutQuote } from '../checkout/reviewed-quote';
import { matchesSavedDeliveryAddress } from '../checkout/saved-address';
import {
  getDeliveryEstimate,
  parseCheckoutInput,
} from '../checkout/validation';
import { getCart } from '../db/repositories/cart';
import { quoteCustomerServiceFee } from '../db/repositories/customer-service-fees';
import { listCustomerAddresses } from '../db/repositories/customers';
import { getDeliveryRates } from '../db/repositories/delivery-rates';
import { digestFormRequest } from '../forms/client-submission';
import { resolvePublishedForm } from '../forms/runtime';
import { calculateBenefitTotals } from '../incentives/benefit-combinations';
import { getVerifiedCompanyReceivingAccount } from '../payments/company-accounts';
import { captureOrderOfferSnapshot } from '../products/offer-order-contract';
import { getBuyerOfferSet } from '../products/public-offers';

export class AdjustmentError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}
export const changedQuote = () =>
  new AdjustmentError(
    'The price, stock, reply time or terms changed. Keep the original order, then check a fresh price.',
  );
export type AdjustmentMethod = 'cod' | 'manual_bank';
export type AdjustmentQuote = {
  quantity: number;
  method: AdjustmentMethod;
  unit: number;
  delivery: number;
  fee: number;
  total: number;
  minDays: number;
  maxDays: number;
  stamp: string;
  // Other parcels keep their original order number and a separate balance.
  retained?: { total: number; subtotal: number; delivery: number; fee: number };
  /** Only requests issued before configurable deadlines omit this. */
  responseHours?: number;
};
export type OriginalLine = {
  orderId: string;
  orderNumber: string;
  itemId: string;
  productId: string;
  sellerId: string;
  name: string;
  sku: string;
  shopCount: number;
  originalQuantity: number;
  originalTotal: number;
  originalSubtotal: number;
  originalFee: number;
  originalDelivery: number;
  snapshot: string | null;
  addressJson: string;
  rates: string;
  buyerId: string;
  subject: string;
  email: string;
  phone: string;
  locale: string;
};

function selection(options: ReadonlyArray<{ name: string; value: string }>) {
  return JSON.stringify(
    options.map((option) => JSON.stringify([option.name, option.value])).sort(),
  );
}

// Build the exact offer in a short-lived, unguessable cart. It never shares a
// cookie or changes the buyer's basket. Like checkout, require enough currently
// available stock for the entire new line, even before the old stock returns.
export async function withAdjustmentQuote<T>(
  db: D1Database,
  row: OriginalLine,
  quantity: number,
  method: AdjustmentMethod,
  responseHours: number | undefined,
  apply: (
    prepared: Awaited<ReturnType<typeof price>> & {
      guards: () => D1PreparedStatement[];
    },
  ) => Promise<T>,
) {
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_ITEM_QUANTITY ||
    (quantity === row.originalQuantity && method === 'cod')
  )
    throw new AdjustmentError(
      'Choose a different quantity or payment method.',
      400,
    );
  const now = Date.now(),
    cartId = crypto.randomUUID(),
    hash = await hashOpaqueToken(crypto.randomUUID());
  const statements = [
    db
      .prepare(
        "INSERT INTO carts(id,anonymous_token_hash,currency,expires_at,created_at,updated_at) VALUES(?,?,'NPR',?,?,?)",
      )
      .bind(cartId, hash, now + 600000, now, now),
  ];
  let guards: () => D1PreparedStatement[];
  if (row.snapshot) {
    const original = captureOrderOfferSnapshot(JSON.parse(row.snapshot));
    const set = await getBuyerOfferSet(db, row.productId, row.buyerId, now);
    const option = set?.offers.find((entry) => entry.id === original.offerId);
    if (
      !set ||
      set.companySellerName ||
      !option?.orderable ||
      option.available < quantity ||
      original.legacySelectionUnknown ||
      original.productId !== row.productId ||
      (original.publicVersionId ?? null) !== (set.publicVersionId ?? null) ||
      original.baseUnit !== option.baseUnit ||
      original.unitsPerOffer !== option.unitsPerOffer ||
      selection(original.selection) !== selection(option.selection)
    )
      throw changedQuote();
    const choice = await prepareReplacementOption(
      db,
      cartId,
      {
        productId: row.productId,
        offerId: option.id,
        versionId: set.versionId,
        publicVersionId: set.publicVersionId,
        pricePaisa: option.pricePaisa,
        quantity,
      },
      now,
      row.buyerId,
    );
    guards = choice.guards;
    statements.push(...guards(), choice.insert);
  } else {
    const current = await db
      .prepare(
        "SELECT sku,price_paisa AS price FROM products WHERE id=? AND seller_id=? AND status='published' AND inventory_quantity>=?",
      )
      .bind(row.productId, row.sellerId, quantity)
      .first<{ sku: string; price: number }>();
    if (!current || current.sku !== row.sku) throw changedQuote();
    guards = () =>
      offerGuard(
        db,
        `EXISTS(SELECT 1 FROM products WHERE id=? AND seller_id=? AND HEX(sku)=HEX(?) AND price_paisa=? AND status='published' AND inventory_quantity>=?)`,
        [row.productId, row.sellerId, row.sku, current.price, quantity],
      );
    statements.push(
      db
        .prepare(
          'INSERT INTO cart_items(id,cart_id,product_id,quantity,created_at,updated_at) VALUES(?,?,?,?,?,?)',
        )
        .bind(crypto.randomUUID(), cartId, row.productId, quantity, now, now),
    );
  }
  await db.batch(statements);
  try {
    const prepared = await price(
      db,
      row,
      hash,
      now,
      quantity,
      method,
      responseHours,
    );
    return await apply({
      ...prepared,
      guards: () => [
        ...guards(),
        ...(prepared.accountVersionId
          ? offerGuard(
              db,
              `EXISTS(SELECT 1 FROM company_payment_account_current c JOIN company_payment_account_versions v ON v.id=c.version_id
       JOIN company_payment_accounts a ON a.id=v.account_id WHERE c.currency='NPR' AND c.version_id=? AND v.status='verified' AND a.latest_version_id=v.id)`,
              [prepared.accountVersionId],
            )
          : []),
      ],
    });
  } finally {
    await db
      .batch([
        db.prepare('DELETE FROM cart_offer_lines WHERE cart_id=?').bind(cartId),
        db.prepare('DELETE FROM cart_items WHERE cart_id=?').bind(cartId),
        db
          .prepare('DELETE FROM carts WHERE id=? AND anonymous_token_hash=?')
          .bind(cartId, hash),
      ])
      .catch(() => undefined);
  }
}

async function price(
  db: D1Database,
  row: OriginalLine,
  hash: string,
  now: number,
  quantity: number,
  method: AdjustmentMethod,
  responseHours: number | undefined,
) {
  const old = readDeliveryPricingSnapshot(row.rates, row.originalDelivery);
  const address = JSON.parse(row.addressJson);
  const pricing = JSON.parse(row.rates);
  if (
    old.kind !== 'current' ||
    old.snapshot.storeCount !== row.shopCount ||
    pricing.district !== address.district ||
    pricing.subsidy ||
    pricing.unitAllocationPolicy ||
    pricing.ncm ||
    pricing.ncmDemo ||
    (row.shopCount > 1 && method !== 'cod') ||
    row.originalSubtotal + row.originalDelivery + row.originalFee !==
      row.originalTotal
  )
    throw changedQuote();
  const partial =
    row.shopCount > 1
      ? await cancellationPreview(
          db,
          {
            orderNumber: row.orderNumber,
            customerId: row.buyerId,
          },
          [row.sellerId],
        )
      : null;
  if (
    partial &&
    (partial.reviewRequired ||
      partial.executionBlocked ||
      partial.order.id !== row.orderId ||
      partial.next.parcels.length !== row.shopCount - 1 ||
      partial.next.total < 1 ||
      partial.parcels.some(
        (parcel) =>
          partial.previous.parcels.find((p) => p.sellerId === parcel.sellerId)
            ?.amount !== parcel.due,
      ))
  )
    throw changedQuote();
  const retained = partial
    ? {
        total: partial.next.total,
        subtotal: partial.next.subtotal,
        delivery: partial.next.delivery,
        fee: partial.next.platformServiceFeePaisa ?? 0,
      }
    : undefined;
  const input = parseCheckoutInput({
    paymentMethod: method,
    customerEmail: row.email,
    customerPhone: row.phone,
    address,
    locale: row.locale,
    deliveryFor: 'self',
    termsAccepted: true,
    idempotencyKey: crypto.randomUUID(),
  }).value;
  if (!input) throw changedQuote();
  const [
    proof,
    cart,
    capabilities,
    rates,
    fee,
    policyContext,
    addresses,
    checkout,
    cancellation,
    account,
  ] = await Promise.all([
    requireCheckoutContactProof(
      db,
      { userId: row.buyerId, authSubject: row.subject },
      row.email,
      row.phone,
    ),
    getCart(db, hash, row.buyerId),
    readCheckoutPaymentCapabilities(db, {
      cartHash: hash,
      customerId: row.buyerId,
    }),
    getDeliveryRates(db),
    quoteCustomerServiceFee(db, now),
    purchaseWindows(db, row.orderId).then(({ windows }) => getCheckoutPolicyContext(windows)),
    listCustomerAddresses(db, row.buyerId),
    resolvePublishedForm(db, 'commerce.checkout'),
    resolvePublishedForm(db, 'commerce.order-cancellation'),
    method === 'manual_bank'
      ? getVerifiedCompanyReceivingAccount(db, now)
      : null,
  ]);
  const line = cart.items[0];
  if (!capabilities[method] || (method === 'manual_bank' && !account))
    throw new AdjustmentError(
      'This payment method is unavailable. Keep the original order or choose cash.',
    );
  if (
    !addresses.some((saved) =>
      matchesSavedDeliveryAddress(input.address, saved),
    )
  )
    throw new AdjustmentError(
      'Your delivery address changed. Ask support to check it before replacing the order.',
    );
  if (
    cart.hasUnavailableItems ||
    cart.items.length !== 1 ||
    line.quantity !== quantity ||
    line.productId !== row.productId ||
    Boolean(line.offerId) !== Boolean(row.snapshot) ||
    !line.pricePaisa ||
    line.sellerId !== row.sellerId ||
    line.nameEn !== row.name ||
    line.quantity > line.inventoryQuantity ||
    line.madeToOrder ||
    checkout.fields.some((field) => field.status === 'active') ||
    cancellation.fields.some((field) => field.status === 'active')
  )
    throw changedQuote();
  const delivery = getDeliveryEstimate(
    input.address.district,
    [line.preparationDays],
    rates,
    1,
  );
  if (!delivery) throw changedQuote();
  const total = calculateBenefitTotals({
    merchandisePaisa: cart.itemSubtotalPaisa,
    promoPaisa: 0,
    referralPaisa: 0,
    creditPaisa: 0,
    deliveryPaisa: delivery.chargePaisa,
    customerFeePaisa: fee.snapshot.chargedPaisa,
  }).payablePaisa;
  const descriptor = {
    sellerId: line.sellerId,
    quantity,
    pricePaisa: line.pricePaisa,
    ...(line.offerId
      ? {
          offerId: line.offerId,
          offerVersionId: line.offerVersionId,
          publicVersionId: line.publicVersionId,
          revision: line.revision,
        }
      : {}),
    ...(line.selectedOffer?.pricingRuleVersion
      ? { pricingRuleVersion: line.selectedOffer.pricingRuleVersion }
      : {}),
  };
  const quote: ReviewedCheckoutQuote = {
    lines: [{ id: line.id, ...descriptor }],
    deliveryPaisa: delivery.chargePaisa,
    walletPaisa: 0,
    referralPaisa: 0,
    promoPaisa: 0,
    payablePaisa: total,
    referralCampaign: null,
    serviceFee: fee.snapshot,
    policyContext,
  };
  // Exclude the random cart line ID, but bind all amounts, option versions, fee
  // attribution, accepted terms, buyer, original delivery and receiving version.
  const stamp = await digestFormRequest([
    row.orderId,
    row.itemId,
    row.originalQuantity,
    row.originalTotal,
    row.buyerId,
    row.subject,
    row.email,
    row.phone,
    row.addressJson,
    row.snapshot,
    method,
    account?.accountVersionId ?? null,
    { ...quote, lines: [descriptor] },
    rates.version,
    delivery.estimatedMinDays,
    delivery.estimatedMaxDays,
    checkout.version,
    cancellation.version,
    // A new policy invalidates an unsent preview. Open requests continue
    // with the exact deadline accepted on the original request.
    ...(responseHours === undefined ? [] : [responseHours]),
    ...(partial ? [partial.fingerprint, retained] : []),
  ]);
  const summary: AdjustmentQuote = {
    quantity,
    method,
    unit: line.pricePaisa,
    delivery: delivery.chargePaisa,
    fee: fee.snapshot.chargedPaisa,
    total,
    minDays: delivery.estimatedMinDays,
    maxDays: delivery.estimatedMaxDays,
    stamp,
    ...(retained ? { retained } : {}),
    ...(responseHours === undefined ? {} : { responseHours }),
  };
  return {
    hash,
    now,
    proof,
    summary,
    partialFingerprint: partial?.fingerprint,
    accountVersionId: account?.accountVersionId ?? null,
    checkoutVersion: checkout.version,
    cancellationVersion: cancellation.version,
    input: {
      ...input,
      customerAuthSubject: row.subject,
      deliveryRateVersion: rates.version,
      reviewedQuote: quote,
    },
  };
}
