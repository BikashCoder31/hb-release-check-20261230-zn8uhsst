'use client';

import { useState } from 'react';
import { storefrontPhoto } from '@/components/catalog/storefront-image';
import Link from 'next/link';
import { ArrowDown, ArrowRight, Heart } from 'lucide-react';
import { WishlistButton } from '@/components/account/wishlist-button';
import { ProductCardOrigin } from '@/components/catalog/product-card-origin';
import { StorefrontPrice } from '@/components/catalog/storefront-price';
import { SellerDisclosure } from '@/components/commerce/seller-disclosure';
import type { HomepageProduct } from '@/lib/db/repositories/products';
import { mediaFrameClass, mediaObjectClass } from '@/lib/media/responsive-media';
import { productSavings } from '@/lib/products/discount';
import styles from './homepage.module.css';

const arrivedSizes = '(min-width: 1360px) 300px, (min-width: 1024px) calc(25vw - 40px), (min-width: 640px) calc(33vw - 32px), calc(50vw - 24px)';
const rankedSizes = '(min-width: 1360px) 240px, (min-width: 1024px) calc(20vw - 32px), (min-width: 640px) calc(33vw - 32px), 224px';

export function HomepageProductCard({
  product,
  rank,
  saved = false,
  signInHref,
  canSave = false,
}: {
  product: HomepageProduct;
  rank?: number;
  saved?: boolean;
  signInHref?: string;
  canSave?: boolean;
}) {
  const savings = product.priceFrom || product.pricePaisa == null ? null : productSavings(product.pricePaisa, product.compareAtPricePaisa);
  const readyToDispatch = product.purchasable && product.madeToOrder === false && product.preparationDays === 0;
  const tag = savings
    ? { label: 'On sale', tone: 'discount' }
    : product.madeToOrder
      ? { label: 'Made to order', tone: 'made' }
      : readyToDispatch
        ? { label: 'Ready to dispatch', tone: 'ready' }
        : { label: product.label, tone: 'default' };

  return (
    <article aria-label={product.name} className={styles.product + (rank ? ' ' + styles.ranked : '')}>
      <Link prefetch={false} href={'/products/' + encodeURIComponent(product.slug)} className={styles.productLink}>
        {rank ? (
          <div data-media-frame="cover" className={mediaFrameClass('cover', `aspect-[3/4] ${styles.photo}`)}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Responsive sources must pass through the original media access checks. */}
            <img loading="lazy" data-media-mode="cover" {...storefrontPhoto(product.image, 'card')} alt={product.imageAlt} sizes={rankedSizes} className={mediaObjectClass('cover')} />
            <span className={styles.rank} aria-hidden="true">{rank}</span>
          </div>
        ) : (
          <div data-media-frame="contain" className={mediaFrameClass('contain', `aspect-square ${styles.photo}`)}>
            {/* eslint-disable-next-line @next/next/no-img-element -- Responsive sources must pass through the original media access checks. */}
            <img loading="lazy" data-media-mode="contain" {...storefrontPhoto(product.image, 'card')} alt={product.imageAlt} sizes={arrivedSizes} className={mediaObjectClass('contain')} style={{ objectFit: 'contain' }} />
            {tag.label ? <span className={styles.tag} data-label={tag.tone}>{tag.label}</span> : null}
          </div>
        )}
        <h3>{product.name}</h3>
        {product.tradingName ? <p>by {product.makerName ?? product.tradingName}</p> : null}
        <ProductCardOrigin value={product.originDisclosure} />
        <div className={styles.price}>
          {product.pricePaisa == null ? 'Price unavailable' : (
            <StorefrontPrice pricePaisa={product.pricePaisa} originalPaisa={product.compareAtPricePaisa} from={product.priceFrom} />
          )}
        </div>
        {product.participationRoute === 'managed_maker' && product.tradingName ? (
          <SellerDisclosure managed supplierName={product.makerName ?? product.tradingName} legalSellerName={product.legalSellerName} />
        ) : null}
        {product.purchasable === false ? <p>{product.shopPaused ? 'Shop on a break' : 'Not available to order yet'}</p> : null}
      </Link>
      {canSave ? (
        <div className={styles.save}>
          {signInHref ? (
            <a href={signInHref} target="_top" aria-label={'Sign in to save ' + product.name} className={styles.guestHeart}>
              <Heart size={18} aria-hidden="true" />
            </a>
          ) : (
            <WishlistButton productId={product.id} initialSaved={saved} compact iconOnly />
          )}
        </div>
      ) : null}
    </article>
  );
}

export function HomepageNewArrivals({
  products,
  savedIds,
  canSave = true,
  signInHref,
}: {
  products: readonly HomepageProduct[];
  savedIds: readonly string[] | null;
  canSave?: boolean;
  signInHref?: string;
}) {
  const [filter, setFilter] = useState<string | null>(null);
  const categories = [...new Map(products.map(product => [product.categorySlug ?? product.category, product.category])).entries()];
  const selected = categories.some(([key]) => key === filter) ? filter : null;
  const visible = selected ? products.filter(product => (product.categorySlug ?? product.category) === selected) : products;
  const moreParams = new URLSearchParams({ sort: 'newest' });
  if (selected && visible[0]?.categorySlug) moreParams.set('category', visible[0].categorySlug);

  return (
    <section id="latest-products" aria-labelledby="new-arrivals-heading" className={styles.section + ' scroll-mt-44'}>
      <div className={styles.shell}>
        <div className={styles.heading}>
          <div>
            <h2 id="new-arrivals-heading">New arrivals</h2>
            <p>Freshly listed by makers and sellers across Nepal.</p>
          </div>
          {categories.length > 1 ? (
            <fieldset className={styles.filters}>
              <legend className="sr-only">Filter new arrivals</legend>
              <button type="button" className={styles.chip} aria-pressed={selected === null} onClick={() => setFilter(null)}>All</button>
              {categories.map(([key, label]) => (
                <button key={key} type="button" className={styles.chip} aria-pressed={selected === key} onClick={() => setFilter(key)}>{label}</button>
              ))}
            </fieldset>
          ) : null}
        </div>
        {visible.length ? (
          <>
            {canSave && savedIds === null ? <p>We couldn’t load your saved items. <Link prefetch={false} href="/account/wishlist">Open your wishlist</Link></p> : null}
            <p className="sr-only" aria-live="polite">{visible.length} {visible.length === 1 ? 'product' : 'products'}</p>
            <div className={styles.arrivals}>
              {visible.map(product => <HomepageProductCard key={product.id} product={product} saved={savedIds?.includes(product.id)}
                signInHref={signInHref} canSave={canSave && savedIds !== null} />)}
            </div>
            <div className="mt-8 flex justify-center">
              <Link prefetch={false} href={'/shop?' + moreParams.toString()} className={styles.outlinedButton}>
                See all new arrivals <ArrowRight size={17} aria-hidden="true" />
              </Link>
            </div>
          </>
        ) : (
          <div className="rounded-2xl border bg-white p-6">
            <h3 className="font-heading text-2xl">Fresh finds are on the way.</h3>
            <p className="mt-2">New products will appear here as soon as they’re ready to shop.</p>
            <Link prefetch={false} href="#categories" className={styles.more}>Explore craft categories <ArrowDown size={16} aria-hidden="true" /></Link>
          </div>
        )}
      </div>
    </section>
  );
}
