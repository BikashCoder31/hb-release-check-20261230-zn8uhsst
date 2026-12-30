import { normalizeDistrict } from './nepal-address';

export const DEFAULT_ADDITIONAL_SHOP_PERCENT = 50;
export interface DeliveryRates {version:string;zones:{valley:number;terai:number;nationwide:number};districts:Record<string,number>;additionalShopPercent?:number}
export const DEFAULT_DELIVERY_RATES:DeliveryRates={version:'initial-150-180-250',zones:{valley:15000,terai:18000,nationwide:25000},districts:{}};
export const DELIVERY_PRICING_POLICY = 'base_plus_half_per_additional_store_v1' as const;

export const PERCENT_DELIVERY_POLICY = 'base_plus_percent_per_additional_store_v2' as const;
export type ManualDeliveryRule = { baseChargePaisa: number } & (
  | { pricingPolicy: typeof DELIVERY_PRICING_POLICY; additionalShopPercent?: never }
  | { pricingPolicy: typeof PERCENT_DELIVERY_POLICY; additionalShopPercent: number }
);
export type DeliveryPricingSnapshot = ManualDeliveryRule & {
  storeCount: number;
  chargePaisa: number;
};

export type DeliveryPricingSnapshotResult =
  | { kind: 'legacy' }
  | { kind: 'invalid' }
  | { kind: 'current'; snapshot: DeliveryPricingSnapshot };

export function validAdditionalShopPercent(percent: unknown): percent is number {
  return typeof percent === 'number' && Number.isSafeInteger(percent) && percent >= 0 && percent <= 100;
}

export function isManualDeliveryPolicy(policy: unknown) {
  return policy === DELIVERY_PRICING_POLICY || policy === PERCENT_DELIVERY_POLICY;
}

// Keep the original snapshot shape for the historical half-price rule.
export function manualDeliveryRule(baseChargePaisa: number, additionalShopPercent = DEFAULT_ADDITIONAL_SHOP_PERCENT): ManualDeliveryRule {
  if (!validAdditionalShopPercent(additionalShopPercent)) throw new Error('Enter a whole percentage from 0 to 100.');
  return additionalShopPercent === DEFAULT_ADDITIONAL_SHOP_PERCENT
    ? { pricingPolicy: DELIVERY_PRICING_POLICY, baseChargePaisa }
    : { pricingPolicy: PERCENT_DELIVERY_POLICY, baseChargePaisa, additionalShopPercent };
}

// Round the full order once, to the nearest paisa with ties rounded up.
export function deliveryChargeForStores(baseChargePaisa: number, storeCount: number, additionalShopPercent = DEFAULT_ADDITIONAL_SHOP_PERCENT) {
  if (!Number.isSafeInteger(baseChargePaisa) || baseChargePaisa < 0 || !Number.isSafeInteger(storeCount) ||
      storeCount < 0 || !validAdditionalShopPercent(additionalShopPercent)) throw new Error('Invalid delivery pricing input.');
  if (!storeCount) return 0;
  const percent = BigInt(100) + BigInt(storeCount - 1) * BigInt(additionalShopPercent);
  const charge = Number((BigInt(baseChargePaisa) * percent + BigInt(50)) / BigInt(100));
  if (!Number.isSafeInteger(charge)) throw new Error('Delivery charge is too large.');
  return charge;
}

export function readDeliveryPricingSnapshot(value: string | null, recordedChargePaisa: number): DeliveryPricingSnapshotResult {
  if (!value) return { kind: 'legacy' };
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { return { kind: 'invalid' }; }
  if (!raw || typeof raw !== 'object') return { kind: 'invalid' };
  if (!('pricingPolicy' in raw)) return 'additionalShopPercent' in raw ? { kind: 'invalid' } : { kind: 'legacy' };
  const { pricingPolicy, additionalShopPercent, baseChargePaisa, storeCount, chargePaisa } = raw as Record<string, unknown>;
  if (!isManualDeliveryPolicy(pricingPolicy) ||
      (pricingPolicy === DELIVERY_PRICING_POLICY ? additionalShopPercent !== undefined : !validAdditionalShopPercent(additionalShopPercent)) ||
      !Number.isSafeInteger(baseChargePaisa) || Number(baseChargePaisa) < 0 ||
      !Number.isSafeInteger(storeCount) || Number(storeCount) < 1 ||
      !Number.isSafeInteger(chargePaisa) || chargePaisa !== recordedChargePaisa) return { kind: 'invalid' };
  const rule = manualDeliveryRule(Number(baseChargePaisa), additionalShopPercent as number | undefined);
  if (rule.pricingPolicy !== pricingPolicy) return { kind: 'invalid' };
  try {
    if (deliveryChargeForStores(rule.baseChargePaisa, Number(storeCount), rule.additionalShopPercent) !== chargePaisa) return { kind: 'invalid' };
  } catch { return { kind: 'invalid' }; }
  return { kind: 'current', snapshot: { ...rule, storeCount: Number(storeCount), chargePaisa } };
}

// Compare the snapshot with the original charge, then check today's total
// against the remaining shops. A cancellation never rewrites the original.
export function savedManualDeliveryPricing(order: {
  deliveryRateSnapshotJson: string | null;
  originalDeliveryPaisa: number;
  deliveryChargePaisa: number;
  originalStoreCount: number;
  currentStoreCount: number;
}) {
  const saved = readDeliveryPricingSnapshot(order.deliveryRateSnapshotJson, order.originalDeliveryPaisa);
  const { originalStoreCount, currentStoreCount } = order;
  if (saved.kind !== 'current' || saved.snapshot.storeCount !== originalStoreCount ||
      currentStoreCount < 0 || currentStoreCount > originalStoreCount) return null;
  const { baseChargePaisa, additionalShopPercent } = saved.snapshot;
  if (deliveryChargeForStores(baseChargePaisa, currentStoreCount, additionalShopPercent) !== order.deliveryChargePaisa) return null;
  return { ...manualDeliveryRule(baseChargePaisa, additionalShopPercent), originalStoreCount, currentStoreCount };
}

export type ShopDeliveryFee = { shop: string; amountPaisa: number };

// Read only the accepted prices. The route, pickup fingerprint and other shops'
// fees must never be copied into the seller's view.
export function savedShopFees(
  value: string | null,
  items: readonly { sellerId: string; sellerName: string; fulfillmentStatus: string }[],
  expectedTotal?: number,
): ShopDeliveryFee[] | undefined {
  if (!value) return;
  let saved: { ncm?: { shipments?: unknown }; chargePaisa?: number; storeCount?: number };
  try { saved = JSON.parse(value); } catch { return; }
  const rows = saved?.ncm?.shipments;
  if (!Array.isArray(rows) || rows.length !== saved.storeCount) return;
  const prices = new Map<string, number>();
  for (const row of rows) {
    if (typeof row?.sellerId !== 'string' || prices.has(row.sellerId) ||
        !Number.isSafeInteger(row.amountPaisa) || row.amountPaisa < 0) return;
    prices.set(row.sellerId, row.amountPaisa);
  }
  if ([...prices.values()].reduce((a, b) => a + b, 0) !== saved.chargePaisa) return;
  const shops = new Map(items.filter(item => item.fulfillmentStatus !== 'cancelled')
    .map(item => [item.sellerId, item.sellerName]));
  const fees: ShopDeliveryFee[] = [];
  for (const [id, shop] of shops) {
    const amountPaisa = prices.get(id);
    if (amountPaisa === undefined) return;
    fees.push({ shop, amountPaisa });
  }
  if (expectedTotal !== undefined && fees.reduce((sum, fee) => sum + fee.amountPaisa, 0) !== expectedTotal) return;
  return fees;
}

export function validateDeliveryRates(value:unknown):Omit<DeliveryRates,'version'>{
 const r=value as DeliveryRates;if(!r||!r.zones||!r.districts||Array.isArray(r.districts)||typeof r.districts!=='object')throw new Error('Enter zone rates and district overrides.');
 const valid=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=100000000;
 if(!['valley','terai','nationwide'].every(z=>valid(r.zones[z as keyof DeliveryRates['zones']])))throw new Error('Rates must be nonnegative amounts up to NPR 1,000,000.');
 const districts:Record<string,number>={};for(const [key,amount] of Object.entries(r.districts)){const canonical=normalizeDistrict(key);if(!canonical||!valid(amount)||canonical in districts)throw new Error('Use recognized, unique districts and valid amounts.');districts[canonical]=amount;}
 if (r.additionalShopPercent !== undefined && !validAdditionalShopPercent(r.additionalShopPercent))
   throw new Error('Enter a whole percentage from 0 to 100 for each extra shop.');
 return {zones:{valley:r.zones.valley,terai:r.zones.terai,nationwide:r.zones.nationwide},districts,
   ...(r.additionalShopPercent === undefined ? {} : { additionalShopPercent: r.additionalShopPercent })};
}
