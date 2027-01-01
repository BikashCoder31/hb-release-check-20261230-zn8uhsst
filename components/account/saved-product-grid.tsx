import Image from 'next/image';
import Link from 'next/link';
import { Package } from 'lucide-react';
import { CollectionPicker } from './collection-picker';
import { WishlistButton } from '@/components/account/wishlist-button';
import { AddSavedToBag } from '@/components/account/add-saved-to-bag';
import type { WishlistProductRow } from '@/lib/db/repositories/customers';
import { fullProductOriginal } from '@/lib/products/offer-price-display';
import { ProductCardOrigin } from '@/components/catalog/product-card-origin';
import { StorefrontPrice } from '@/components/catalog/storefront-price';
import { mediaFrameClass, mediaObjectClass, mediaSizes } from '@/lib/media/responsive-media';

export function SavedProductGrid({ items, collection }: {
  items: readonly WishlistProductRow[];
  collection?: {actor:string;enabled:boolean;label:string;labels:string[];revisions:Map<string,string|null>};
}) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
      {items.map(item => {
        const href = '/products/' + encodeURIComponent(item.slug);
        const enabled = item.purchasable !== false && item.inventoryQuantity > 0 && item.pricePaisa !== null;
        const options = item.offerSet?.offers.filter(offer => offer.orderable) ?? [];
        const selected = item.offerSet?.axes.length === 0 && options.length === 1 ? options[0] : null;
        const offer = selected && item.offerSet ? {
          offerId: selected.id, versionId: selected.versionId, pricePaisa: selected.pricePaisa, publicVersionId: item.offerSet.publicVersionId,
        } : undefined;
        return (
          <article key={item.id} className="flex min-w-0 flex-col gap-2">
            <div className="relative min-w-0">
              <Link href={href} className="group block rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a8232e]" aria-label={item.nameEn}>
                <div data-media-frame="cover" className={mediaFrameClass('cover', 'account-surface aspect-square rounded-xl border border-[#e3d8c7] bg-[#fdfbf7]')}>
                  {item.primaryMediaId ? (
                    <Image src={`/api/product-media/${item.primaryMediaId}`} alt={item.nameEn} fill unoptimized
                      data-media-mode="cover" sizes={mediaSizes.savedProduct}
                      className={mediaObjectClass('cover')} />
                  ) : <Package className="absolute left-1/2 top-1/2 size-9 -translate-x-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />}
                </div>
              </Link>
              <div className="absolute right-1 top-1 max-w-[calc(100%-0.5rem)]">
                <WishlistButton productId={item.id} initialSaved compact iconOnly />
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <Link href={href} className="block min-h-11 rounded-md text-sm leading-snug focus-visible:outline-2 focus-visible:outline-[#a8232e]">
                <span className="block break-words font-semibold">{item.nameEn}</span>
                <ProductCardOrigin value={item.originDisclosure} />
                <span className="mt-0.5 block text-[#465573]">
                  {item.pricePaisa === null ? 'Price unavailable' : (
                    <StorefrontPrice pricePaisa={item.pricePaisa} from={item.priceFrom}
                      originalPaisa={fullProductOriginal(item)} />
                  )}
                </span>
              </Link>
              {!enabled ? <p className="mt-1 text-xs text-muted-foreground">{item.shopPaused ? 'Shop on a break' : 'Currently unavailable'}</p> : null}
            </div>
            <AddSavedToBag productId={item.id} href={href} enabled={enabled} offer={offer} choose={Boolean(item.offerSet && !offer)} />
            {collection && <CollectionPicker key={collection.revisions.get(item.id) ?? item.savedAt}
              actor={collection.actor} enabled={collection.enabled} label={collection.label} labels={collection.labels}
              productId={item.id} savedAt={item.savedAt} revision={collection.revisions.get(item.id) ?? null} />}
          </article>
        );
      })}
    </div>
  );
}
