import { ProductDiscount } from '@/components/catalog/product-discount';
import { bagNeedsReview } from '@/lib/checkout/parcel-display';
import type { CartItemRow } from '@/lib/db/repositories/cart';

type Line = Pick<
  CartItemRow,
  | 'offerId'
  | 'offerVersionId'
  | 'publicVersionId'
  | 'selectedOffer'
  | 'currentChoice'
  | 'pricePaisa'
  | 'quantity'
  | 'inventoryQuantity'
  | 'productStatus'
>;

// A changed line keeps its old price until the buyer confirms it. Never pair
// that price with a newer offer's original price, even if the amount matches.
export function CartOfferSavings({ item }: { item: Line }) {
  const { selectedOffer: offer, currentChoice: current, quantity } = item;
  if (
    !offer?.compareAtPricePaisa ||
    !current ||
    bagNeedsReview(item) ||
    offer.id !== item.offerId ||
    offer.pricePaisa !== item.pricePaisa ||
    offer.versionId !== item.offerVersionId ||
    current.versionId !== item.offerVersionId ||
    current.publicVersionId !== item.publicVersionId
  )
    return null;
  return (
    <span className="col-span-full min-w-0 wrap-anywhere">
      <ProductDiscount
        pricePaisa={offer.pricePaisa * quantity}
        originalPaisa={offer.compareAtPricePaisa * quantity}
      />
    </span>
  );
}
