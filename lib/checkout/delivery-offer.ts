import { shopDeliveryAmounts } from '../documents/billing';
import { splitOriginalPaisa } from '../cancellation/accounting';

export type DeliveryOffer = { revision: string; capPaisa: number };
export type DeliverySaving = {
  revision: string;
  amountPaisa: number;
  grossPaisa: number;
};
type ShopRate = { sellerId: string; amountPaisa: number };

// Share the approved saving in proportion to the original shop fees. Freeze the
// exact remainder once, so later returns and cancellations cannot reprice it.
export function priceDeliveryOffer(
  offer: DeliveryOffer | undefined,
  estimate: { chargePaisa: number; baseChargePaisa: number; additionalShopPercent?: number },
  sellerIds: readonly string[],
  courierRates?: readonly ShopRate[],
) {
  const { chargePaisa: grossPaisa, baseChargePaisa: basePaisa } = estimate;
  if (!offer || !grossPaisa) return;
  const rates =
    courierRates ??
    shopDeliveryAmounts([...new Set(sellerIds)].sort(), basePaisa, estimate.additionalShopPercent);
  const amountPaisa = Math.min(offer.capPaisa, grossPaisa);
  const parts = splitOriginalPaisa(
    amountPaisa,
    rates.map((row) => ({ id: row.sellerId, amount: row.amountPaisa })),
  );
  const charges = rates.map((row) => ({
    sellerId: row.sellerId,
    amountPaisa: row.amountPaisa - parts.get(row.sellerId)!,
  }));
  const saving: DeliverySaving = {
    revision: offer.revision,
    amountPaisa,
    grossPaisa,
  };
  return { saving, charges, chargePaisa: grossPaisa - amountPaisa };
}
