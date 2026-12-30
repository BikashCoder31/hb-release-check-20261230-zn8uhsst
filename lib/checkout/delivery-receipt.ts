import { savedShopFees as readShipmentFees } from './delivery-rates';

// Show an order-wide saving only while the full accepted charge remains.
export function savedDeliverySaving(
  value: string | null,
  expectedPaisa: number,
) {
  if (!value) return;
  try {
    const { subsidy, chargePaisa } = JSON.parse(value);
    if (
      subsidy &&
      chargePaisa === expectedPaisa &&
      Number.isSafeInteger(subsidy.amountPaisa) &&
      subsidy.amountPaisa > 0 &&
      subsidy.grossPaisa - subsidy.amountPaisa === chargePaisa
    )
      return subsidy.amountPaisa as number;
  } catch {
    /* Older receipts may not have a rate card. */
  }
}

export function savedShopFees(
  value: string | null,
  items: Parameters<typeof readShipmentFees>[1],
  expectedTotal?: number,
) {
  if (!value) return;
  try {
    const saved = JSON.parse(value);
    if (saved?.subsidy) {
      // A discounted order keeps the courier quote as well as the accepted
      // prices. Validate only the latter with the same totals and shop filter.
      value = JSON.stringify({
        storeCount: saved.storeCount,
        chargePaisa: saved.chargePaisa,
        ncm: { shipments: saved.subsidy.charges },
      });
    }
  } catch {
    return;
  }
  return readShipmentFees(value, items, expectedTotal);
}
