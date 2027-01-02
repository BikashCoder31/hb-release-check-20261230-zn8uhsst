import { ProductQuestions } from '@/components/commerce/product-questions';
import { questionCard } from '@/lib/products/question-source';
import { holidayMessage } from '@/lib/sellers/holiday-mode';
import { otherShopProducts } from '@/lib/catalog/related-listings';
import { showControl } from '@/lib/control-centre/access';
import './product-page.module.css';
import { ComparePicker } from '@/components/catalog/compare-picker';
import { ProductCard } from '@/components/catalog/product-card';
import { displayWindows } from '@/lib/returns/purchase-windows';
import { StorefrontProductDetail } from '../../../components/catalog/storefront-product-detail';
import { readCartLimits } from '@/lib/cart/limits';
import {OfferAddToCart} from '@/components/commerce/offer-add-to-cart';
import { ncmRateCheckout } from '@/lib/delivery/ncm-checkout';
import {getDeliveryRates} from '@/lib/db/repositories/delivery-rates';

import {productPhotoUrls,publicUrl,productStructuredData,safeJsonLd} from '@/lib/seo/discovery';
import { env } from 'cloudflare:workers';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  ChevronRight,
  PackageCheck,
  Star,
} from 'lucide-react';


import { SiteFooter } from '@/components/layout/site-footer';
import { SiteHeader } from '@/components/layout/site-header';
import { cache } from 'react';
import { requireDatabase } from '@/lib/db/d1';
import { PublicCatalogueRequest } from '@/lib/products/public-catalogue-query';
import { productForBuyer } from '@/lib/products/public-offers';
import { getPublishedProductBySlug, getUnavailablePublishedProductBySlug } from '@/lib/db/repositories/products';
import { getCustomerReadContext } from '@/lib/auth/customer';
import {
  getReviewableOrderItem,
  isWishlisted,
  publishedReviewPage,
} from '@/lib/db/repositories/customers';
import { WishlistButton } from '@/components/account/wishlist-button';
import { HelpfulVote } from '@/components/commerce/review-tools';
import { ReviewGallery } from '@/components/commerce/review-gallery';
import { helpfulStates, reviewGallery, reviewFormOptions } from '@/lib/reviews/tools';
import { ReviewTags } from '@/components/commerce/review-tags';
import { reviewOffer } from '@/lib/incentives/review-rewards';
import { ReviewForm } from '@/components/account/review-form';
import {ReviewPhotos,PublicSellerReply} from '@/components/commerce/review-attachments';
import {getReviewExtras} from '@/lib/db/repositories/review-extras';
import { signInPath } from '@/app/auth';
import { RecentlyViewed } from '@/components/catalog/recently-viewed';
import { formatPaisaExact } from '@/lib/marketplace/money-display';
import { mediaSizes } from '@/lib/media/responsive-media';

export const dynamic = 'force-dynamic';

// React shares these reads between metadata and the page for this render only.
const loadProduct = cache(async (slug: string) => {
  const database = requireDatabase(env as unknown as { DB?: D1Database });
  const catalogue = new PublicCatalogueRequest(database);
  const product = await getPublishedProductBySlug(database, slug, catalogue);
  return { product, database, catalogue };
});

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const { product } = await loadProduct(slug);
  if (!product) return { title: 'Product not found', robots:{index:false,follow:false} };
  return {
    alternates:{canonical:publicUrl('/products/'+encodeURIComponent(product.slug))},
    openGraph: {
      type: 'website',
      title: product.nameEn,
      description: product.descriptionEn.slice(0, 155),
      url: publicUrl('/products/' + encodeURIComponent(product.slug)),
      images: productPhotoUrls(product.media).slice(0, 1).map(url => ({ url, alt: product.nameEn })),
    },
    title: product.nameEn,
    description: product.descriptionEn.slice(0, 155),
  };
}

export default async function ProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ offer?: string | string[]; colour?: string | string[]; size?: string | string[]; photoPage?: string }>;
}) {
  const { slug } = await params;
  const query = await searchParams;
  const { product, database, catalogue } = await loadProduct(slug);
  if (!product) {
    const unavailable = await getUnavailablePublishedProductBySlug(database, slug);
    if (!unavailable) notFound();
    return (
      <div className="min-h-screen bg-background">
        <SiteHeader />
        <main tabIndex={-1} id="main-content" className="shell py-16 sm:py-24">
          <Link href="/shop" className="section-link">← Back to collection</Link>
          <section className="mt-8 max-w-2xl rounded-3xl border bg-card p-8 sm:p-12">
            <p className="eyebrow">Currently unavailable</p>
            <h1 className="mt-3 font-heading text-4xl tracking-tight">{unavailable.nameEn}</h1>
            <p className="mt-4 leading-7 text-muted-foreground">
              This product cannot be purchased right now. Existing buyers can still use their order history for delivery, support, returns, and refunds.
            </p>
            <Link href="/shop" className="section-link mt-6">Browse available products →</Link>
          </section>
        </main>
        <SiteFooter />
      </div>
    );
  }
  const [{ customer, authenticated }, deliveryRates] = await Promise.all([getCustomerReadContext(), getDeliveryRates(database)]);
  // Keep the cached public row and search metadata unchanged. Only the
  // signed-in buyer sees a purchase button for the reviewed company item.
  const purchase = await productForBuyer(database,product,customer?.userId);
  const [reviewsOpen,ordersOpen,compare,zoom] = await Promise.all([
    showControl(database,'reviews'), showControl(database,'orders'),
    showControl(database,'productCompare'), showControl(database,'mediaZoom',product.sellerId),
  ]);
  const [{reviews, rating}, saved, reviewable, myReview, related] = await Promise.all([
    publishedReviewPage(database, product.id),
    customer ? isWishlisted(database, customer.userId, product.id) : false,
    customer && reviewsOpen
      ? getReviewableOrderItem(database, customer.userId, product.id)
      : null,
    customer ? database.prepare('SELECT status FROM product_reviews WHERE customer_id=? AND product_id=? ORDER BY created_at DESC LIMIT 1').bind(customer.userId,product.id).first<{status:string}>() : null,
    otherShopProducts(database, product, catalogue),
  ]);
  const reviewIds = reviews.map(review => review.id);
  const [questions, extras, gallery, votes, helpfulOpen, reviewOptions] = await Promise.all([
    questionCard(database, product.id, customer?.userId ?? null).catch(() => null),
    getReviewExtras(database, reviewIds),
    reviews.length ? reviewGallery(database, product.id, query?.photoPage) : null,
    helpfulStates(database, reviewIds, customer?.userId),
    reviews.length ? showControl(database, 'reviewHelpful') : false,
    reviewable && customer ? reviewFormOptions(database) : null,
  ]);
  const selection = gallery ? new URLSearchParams() : null;
  if (typeof query?.offer === 'string') selection?.set('offer', query.offer);
  if (typeof query?.colour === 'string') selection?.set('colour', query.colour);
  if (typeof query?.size === 'string') selection?.set('size', query.size);
  const galleryPath = '/products/' + encodeURIComponent(product.slug) + (selection?.size ? '?' + selection.toString() : '');
  return (
    <div className="min-h-screen bg-[#f5efe3] text-[#14213d]">
      <script type="application/ld+json" dangerouslySetInnerHTML={{__html:safeJsonLd(productStructuredData(ordersOpen ? product : { ...product, purchasable: false }, rating))}} />
      <SiteHeader />
      <main tabIndex={-1} id="main-content" className="mx-auto w-[calc(100%-2rem)] max-w-[1264px] pb-16 pt-4 md:w-[calc(100%-6rem)] md:pt-5">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-[#675b4e]">
          <Link href="/" className="inline-flex min-h-11 items-center rounded hover:underline">Home</Link>
          <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
          <Link href="/shop" className="inline-flex min-h-11 items-center rounded hover:underline">Shop all</Link>
          <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="wrap-break-word">{product.categoryName}</span>
        </nav>
        <StorefrontProductDetail returnWindows={await displayWindows(database)}
          product={purchase}
          zoom={zoom}
          newOrdersPaused={!ordersOpen || product.shopPaused}
          initialChoice={{
            offer: Array.isArray(query?.offer) ? query.offer[0] : query?.offer,
            colour: Array.isArray(query?.colour) ? query.colour[0] : query?.colour,
            size: Array.isArray(query?.size) ? query.size[0] : query?.size,
          }}
          deliveryRates={deliveryRates}
          courierRates={Boolean(ncmRateCheckout(env))}
          hasReviews={reviews.length > 0}
          rating={rating.average === null ? null : { value: Number(Number(rating.average).toFixed(1)), count: rating.count }}
          purchaseActions={
            <>
              {product.shopPaused ? <output className="block mb-3 rounded-xl bg-secondary p-3 font-semibold">{holidayMessage}</output> : null}
              <OfferAddToCart quantityLimit={(await readCartLimits(database)).limits.itemQuantity} ordersOpen={ordersOpen && !product.shopPaused} productId={product.id} available={purchase.inventoryQuantity} pricePaisa={purchase.pricePaisa} purchasable={purchase.canSaveToCart ?? purchase.purchasable} productPage />
              <div className="mt-3">
                {purchase.offerSet && !purchase.offerSet.orderable && related.some(item => item.purchasable) &&
                <a className="flex min-h-11 items-center font-semibold underline" href="#more-from-shop">See other products from this shop</a>}
              {compare && <ComparePicker slug={product.slug} name={product.nameEn}/>}
              <WishlistButton
                  productId={product.id}
                  initialSaved={saved}
                  signInPath={authenticated ? undefined : signInPath(`/products/${product.slug}`)}
                />
              </div>
            </>
          }
        />
        {related.length ? <section id="more-from-shop" aria-label="More from this seller" className="mt-12 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="wrap-break-word font-heading text-3xl font-semibold">More from {product.makerName ?? product.tradingName}</h2>
            <Link href={`/makers/${encodeURIComponent(product.sellerId)}`} className="inline-flex min-h-11 items-center rounded text-sm font-semibold underline underline-offset-4">See the shop</Link>
          </div>
          <div className="grid grid-cols-2 gap-4 md:gap-5 lg:grid-cols-4">
            {related.map(item => (
              <ProductCard key={item.id} sizes={mediaSizes.shopGrid} product={{
                ...item, name: item.nameEn, category: item.categoryName,
                image: `/api/product-media/${encodeURIComponent(item.primaryMediaId!)}`, imageAlt: item.nameEn,
                price: item.pricePaisa === null ? '' : formatPaisaExact(item.pricePaisa).replace(/^NPR /, '').replace(/\.00$/, ''),
              }} />
            ))}
          </div>
        </section> : null}
        {questions && <ProductQuestions card={questions} actor={customer?.userId ?? null} signIn={signInPath('/products/' + product.slug)} />}
        <section id="reviews" className="mt-14 border-t pt-10">
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="min-w-0">
              <p className="eyebrow">Verified purchases</p>
              <h2 className="mt-2 font-heading text-3xl">Customer reviews</h2>
              {gallery && <ReviewGallery gallery={gallery} path={galleryPath}/>}
              {reviews.length ? (
                <div className="mt-6 space-y-4">
                  {reviews.map((review) => (
                    <article
                      key={review.id}
                      className="min-w-0 rounded-2xl border bg-card p-5 wrap-anywhere"
                    >
                      <div
                        className="flex items-center gap-1 text-amber-600"
                        aria-label={`${review.rating} out of 5 stars`}
                      >
                        {Array.from({ length: 5 }, (_, index) => (
                          <Star
                            key={index}
                            className={`size-4 ${index < review.rating ? 'fill-current' : ''}`}
                          />
                        ))}
                      </div>
                      {extras.offered?.has(review.id) && <p className="text-sm text-muted-foreground">Points were offered for this review. Every rating had the same offer.</p>}
                      <ReviewTags words={extras.tagWords?.get(review.id)} tags={extras.tags.get(review.id)} />
                      {review.title ? (
                        <h3 className="mt-3 font-semibold">{review.title}</h3>
                      ) : null}
                      {review.body && <p className="mt-2 whitespace-pre-wrap text-base leading-7 text-muted-foreground">{review.body}</p>}
                      <p className="mt-3 text-xs font-semibold">
                        <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-1 text-primary"><PackageCheck className="size-3.5" aria-hidden="true"/> Verified purchase</span>
                      </p>
                      <ReviewPhotos photos={extras.photos.filter(p=>p.reviewId===review.id)}/>
                      {votes.has(review.id) && <HelpfulVote id={review.id} actorId={customer?.userId} initial={votes.get(review.id)!}
                        enabled={helpfulOpen} key={[customer?.userId, review.id, votes.get(review.id)?.version].join('/')}/>}
                      <PublicSellerReply reply={extras.replies.find(r=>r.reviewId===review.id)}/>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="mt-5 text-sm text-muted-foreground">
                  No published reviews yet.
                </p>
              )}
            </div>
            <div>
              {reviewable && customer && reviewOptions ? (
                <>
                  <h2 className="font-heading text-2xl wrap-anywhere">
                    {reviewOptions.reviewWords.heading.en}
                    <span lang="ne" className="mt-1 block text-xl">{reviewOptions.reviewWords.heading.ne}</span>
                  </h2>
                  <ReviewForm
                    rewardOffer={await reviewOffer(database, customer.userId, reviewable.orderItemId)}
                    {...reviewOptions}
                    actorId={customer.userId}
                    productId={product.id}
                    orderItemId={reviewable.orderItemId}
                    orderNumber={reviewable.orderNumber}
                  />
                </>
              ) : (
                <div className="rounded-2xl bg-secondary/35 p-5 text-sm leading-6 text-muted-foreground">
                  {myReview ? (myReview.status==='pending' ? 'Thank you—your review and photos are awaiting moderation.' : myReview.status==='published' ? 'Thank you for sharing your verified-purchase review.' : 'Your review was not published. Contact support if you need help with the decision.') : reviewsOpen ? 'Sign in after delivery to rate this item.' : 'New reviews are paused.'}
                </div>
              )}
            </div>
          </div>
        </section>
        <RecentlyViewed currentProductId={product.id} authenticated={Boolean(customer)} />
      </main>
      <SiteFooter />
    </div>
  );
}
