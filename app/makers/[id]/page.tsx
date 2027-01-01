import { env } from 'cloudflare:workers';
import Image from 'next/image';
import { storefrontPhoto } from '@/components/catalog/storefront-image';
import Link from 'next/link';
import { ArrowUpRight, ImageIcon, MapPin, ShieldCheck } from 'lucide-react';
import { notFound } from 'next/navigation';

import { SiteFooter } from '@/components/layout/site-footer';
import { SiteHeader } from '@/components/layout/site-header';
import { ZoomPhoto } from '@/components/catalog/zoom-photo';
import { ShopReport } from '@/components/catalog/shop-report';
import { ShopActions } from '@/components/catalog/shop-actions';
import { MakerWorkshopVideo } from '@/components/catalog/maker-workshop-video';
import { requireDatabase } from '@/lib/db/d1';
import {
  getPublicMakerProfile,
  listPublishedProductsByMaker,
  type MakerProductRow,
} from '@/lib/db/repositories/customers';
import { fullProductOriginal } from '@/lib/products/offer-price-display';
import { ProductCardOrigin } from '@/components/catalog/product-card-origin';
import { StorefrontPrice } from '@/components/catalog/storefront-price';
import { showControl } from '@/lib/control-centre/access';
import { listingOrderBlock } from '@/lib/catalog/order-availability';
import { holidayMessage, readShopHolidays } from '@/lib/sellers/holiday-mode';
import { mediaFrameClass, mediaObjectClass, mediaSizes } from '@/lib/media/responsive-media';
import { managedMakerDisplayName, type CraftExperienceBand } from '@/lib/sellers/participation';
import { getReviewedPublicProfileExtras } from '@/lib/sellers/public-profile-media';
import { cn } from '@/lib/utils';

const shell = 'mx-auto w-[calc(100%-2rem)] max-w-[1264px] md:w-[calc(100%-6rem)]';
const sectionHeading = 'font-heading text-[clamp(2rem,3.5vw,2.5rem)] font-medium leading-[1.1] tracking-tight';
const action = 'inline-flex min-h-11 min-w-0 max-w-full items-center justify-center gap-2 rounded-[10px] px-4 py-2 text-sm font-semibold focus-visible:outline-[#14213D]';
const experienceLabels: Record<CraftExperienceBand, string> = {
  beginner: 'Beginner',
  less_than_one_year: 'Less than one year',
  one_to_three_years: '1–3 years',
  four_to_ten_years: '4–10 years',
  more_than_ten_years: 'More than ten years',
};

type ProfileMedia = NonNullable<Awaited<ReturnType<typeof getReviewedPublicProfileExtras>>>['media'][number];

function profileMediaHref(id: string) {
  return '/api/profile-media/' + encodeURIComponent(id);
}

function WorkshopPhoto({ photo, makerName, zoom, lead = false }: {
  photo: ProfileMedia; makerName: string; zoom: boolean; lead?: boolean;
}) {
  return (
    <figure className="min-w-0">
      <div data-media-frame="cover" className={mediaFrameClass('cover', cn('rounded-[20px] bg-[#E8DDCB]', lead ? 'aspect-[5/4]' : 'h-56 md:h-[300px]'))}>
        <Image src={profileMediaHref(photo.id)} alt={photo.caption ? '' : `Workshop photo from ${makerName}`} fill
          unoptimized priority={lead} data-media-mode="cover"
          sizes="(min-width: 1360px) 610px, (min-width: 1024px) 50vw, 100vw" className="object-cover" />
        {zoom && <ZoomPhoto src={profileMediaHref(photo.id)} alt={photo.caption || `Workshop photo from ${makerName}`} />}
      </div>
      {photo.caption ? <figcaption className="mt-2 text-sm text-[#465573]">{photo.caption}</figcaption> : null}
    </figure>
  );
}

function WorkshopGallery({ photos, videos, cover, makerName, zoom }: {
  photos: readonly ProfileMedia[]; videos: readonly ProfileMedia[]; cover?: ProfileMedia; makerName: string; zoom: boolean;
}) {
  return (
    <section aria-labelledby="maker-workshop" className="bg-white py-12 md:py-[72px]">
      <div className={shell}>
        <h2 id="maker-workshop" className={sectionHeading + ' scroll-mt-44'}>Inside the <em className="text-[#A8232E]">workshop</em></h2>
        <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {photos.map((photo, index) => (
            <div key={photo.id} className={index === 0 ? 'md:col-span-2' : ''}>
              <WorkshopPhoto photo={photo} makerName={makerName} zoom={zoom} />
            </div>
          ))}
          {videos.map(video => (
            <MakerWorkshopVideo key={video.id} src={profileMediaHref(video.id)}
              poster={cover ? profileMediaHref(cover.id) : undefined}
              caption={video.caption} inline={video.kind === 'maker_video'} />
          ))}
        </div>
      </div>
    </section>
  );
}

function MakerProductCard({ product, blocked }: { product: MakerProductRow; blocked: string | null }) {
  const dispatch = !blocked
    ? Number(product.madeToOrder) === 1 ? 'Made to order'
      : product.preparationDays === 0 && product.inventoryQuantity > 0 ? 'Ready to dispatch' : null
    : null;
  return (
    <Link href={`/products/${product.slug}`} className="group min-w-0 rounded-[16px] focus-visible:outline-[#14213D]">
      <div data-media-frame="cover" className={mediaFrameClass('cover', 'aspect-square rounded-[16px] bg-[#E8DDCB]')}>
        {product.primaryMediaId ? (
          // eslint-disable-next-line @next/next/no-img-element -- Responsive sources must pass through the original media access checks.
          <img loading="lazy" {...storefrontPhoto(`/api/product-media/${product.primaryMediaId}`, 'card')} alt={product.nameEn} data-media-mode="cover"
            width={600} height={600} sizes={mediaSizes.makerGrid}
            className={mediaObjectClass('cover', 'motion-safe:transition-transform motion-safe:group-hover:scale-[1.025]')} />
        ) : <div aria-hidden="true" className="absolute inset-0 grid place-items-center"><ImageIcon className="size-8 text-[#6C6255]" /></div>}
      </div>
      <h3 className="mt-3 text-sm font-bold leading-snug sm:text-base">{product.nameEn}</h3>
      <ProductCardOrigin value={product.originDisclosure} />
      <div className="mt-2 flex flex-wrap items-start justify-between gap-1.5">
        <p className="text-sm font-bold sm:text-base">
          {product.pricePaisa === null ? 'Price unavailable' : (
            <StorefrontPrice pricePaisa={product.pricePaisa}
              originalPaisa={fullProductOriginal(product)} from={product.priceFrom} />
          )}
        </p>
        {dispatch ? <p className={`rounded-full px-2.5 py-1 text-xs font-semibold ${dispatch === 'Ready to dispatch' ? 'bg-[#E1EEE5] text-[#1F4D35]' : 'bg-[#EDE4D3] text-[#14213D]'}`}>{dispatch}</p> : null}
      </div>
      {blocked ? <p className="mt-1.5 text-sm text-[#465573]">{blocked}</p> : null}
    </Link>
  );
}

export default async function MakerPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const database = requireDatabase(env as unknown as { DB?: D1Database });
  const [maker, products] = await Promise.all([
    getPublicMakerProfile(database, id),
    listPublishedProductsByMaker(database, id),
  ]);
  if (!maker) notFound();
  const [reviewed, search, filters, holiday, follow, share, ordersOpen, stories, zoom, reports] = await Promise.all([
    getReviewedPublicProfileExtras(database, id), showControl(database, 'shopSearch', id), searchParams, readShopHolidays(database,[id]),
    showControl(database,'shopFollowing',id),showControl(database,'shopSharing',id),showControl(database,'orders'),
    showControl(database,'shopStories',id),showControl(database,'mediaZoom',id),showControl(database,'shopReports',id),
  ]);
  const extras = stories ? reviewed : null;
  const query = search && typeof filters?.find === 'string' ? filters.find.trim().slice(0, 100) : '';
  const available = search && filters?.available === '1';
  const words = query.normalize('NFC').toLowerCase().split(/\s+/);
  const matches = products.map(product => ({
    product, blocked: holiday.paused ? 'Shop on a break' : listingOrderBlock(product, ordersOpen),
  })).filter(({ product, blocked }) => {
    if (available && blocked) return false;
    const text = [product.nameEn, product.nameNe, product.categoryName, product.categoryNameNe].join(' ').normalize('NFC').toLowerCase();
    return words.every(word => text.includes(word));
  });
  const path = '/makers/' + encodeURIComponent(id) + '#maker-products';
  const managed = maker.participationRoute === 'managed_maker';
  const displayName = managed ? managedMakerDisplayName(maker.tradingName) : maker.tradingName;
  const [leadPhoto, ...workshopPhotos] = extras?.media.filter(file => file.kind === 'profile_image') ?? [];
  const videos = extras?.media.filter(file => file.kind !== 'profile_image') ?? [];
  const galleryPhotos = workshopPhotos;
  const socialLinks = Object.entries(extras?.socialLinks ?? {}).filter(([, url]) => url && /^https:\/\//i.test(url));
  const hasStory = stories && Boolean(maker.businessDescription || leadPhoto || videos.length ||
    extras?.craftExperience.length || extras?.specialties || socialLinks.length);
  const commonCategory = products[0]?.categorySlug && products.every(product => product.categorySlug === products[0].categorySlug)
    ? products[0] : null;

  return (
    <>
      <SiteHeader />
      <main tabIndex={-1} id="main-content" className="bg-[#F3EEE3] text-[#14213D]">
        <header className={shell + ' pt-3 md:pt-5'}>
          <div className="min-w-0">
            <nav className="flex flex-wrap items-center gap-x-2 text-sm text-[#465573]" aria-label="Breadcrumb">
              <Link href="/" className="inline-flex min-h-11 items-center hover:underline">Home</Link>
              <span aria-hidden="true">/</span>
              <Link href="/shop" className="inline-flex min-h-11 items-center hover:underline">Shop</Link>
              <span aria-hidden="true">/</span>
              <span aria-current="page">{maker.tradingName}</span>
            </nav>
            <h1 id="maker-name" className="mt-1 wrap-anywhere font-heading text-[clamp(2rem,4vw,3rem)] font-medium leading-[1.03] tracking-tight">{displayName}</h1>
            {holiday.paused ? <output className="block mt-4 rounded-xl border border-[#D7C7AD] bg-white p-4 font-semibold">{holidayMessage}</output> : null}
            {!ordersOpen && <p className="mt-4 font-semibold">New orders are paused. You can still browse this shop.</p>}
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
              <p className="inline-flex items-center gap-1.5 rounded-full bg-[#E1EEE5] px-3 py-1 text-[#1F4D35]">
                <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
                {managed ? 'Approved Managed Maker' : 'Approved seller'}
              </p>
              {maker.publicCity ? (
                <p className="inline-flex items-center gap-1.5 rounded-full border border-[#E4DACA] bg-white px-3 py-1 text-[#465573]">
                  <MapPin className="size-4 shrink-0" aria-hidden="true" />{maker.publicCity}
                </p>
              ) : null}
              {hasStory && <Link href="#maker-story" className="inline-flex min-h-11 items-center px-2 underline underline-offset-4">Meet the maker</Link>}
            </div>
            <ShopActions shopId={id} follow={follow} share={share}/>
          </div>
        </header>

        <section id="maker-products" aria-labelledby="maker-collection" className={`${shell} scroll-mt-44 pt-5 pb-8 md:pt-7`}>
          <div className="flex flex-wrap items-end justify-between gap-x-5">
            <div className="min-w-0">
              <h2 id="maker-collection" className={sectionHeading}>Shop products</h2>
              <p className="mt-1 text-[15px] text-[#465573]">{products.length} {products.length === 1 ? 'piece' : 'pieces'} from {maker.tradingName}</p>
            </div>
            <Link href={commonCategory ? `/shop?category=${encodeURIComponent(commonCategory.categorySlug)}` : '/shop'}
              className="inline-flex min-h-11 min-w-0 items-center text-sm font-semibold text-[#A8232E] underline underline-offset-4 focus-visible:outline-[#14213D]">
              {commonCategory ? `Shop all ${commonCategory.categoryName.toLowerCase()}` : 'Shop all products'}
            </Link>
          </div>
          {search && products.length > 0 ? (
            <search aria-label="Search this shop"><form data-form-id="catalog.shop-search" method="get" action={path}
              className="mt-5 flex flex-wrap items-end gap-x-4 gap-y-2 rounded-2xl border bg-white p-4 text-sm">
              <label className="min-w-0 flex-[1_1_16rem] font-semibold">Search this shop
                <input type="search" name="find" key={query} defaultValue={query} maxLength={100}
                  placeholder="Try a name or category" className="mt-1 block min-h-11 w-full rounded-lg border px-3 font-normal" />
              </label>
              <label className="inline-flex min-h-11 items-center gap-2">
                <input type="checkbox" className="size-5" name="available" value="1" key={String(available)} defaultChecked={available}/>
                Available to order
              </label>
              <button type="submit" className={action + ' bg-[#14213D] text-white'}>Find items</button>
              {query || available ? <Link href={path} className={action + ' underline'}>Clear search</Link> : null}
            </form></search>
          ) : null}
          {query || available ? <output className="mt-4 block text-sm">{matches.length
            ? matches.length + (matches.length === 1 ? ' matching item' : ' matching items')
            : 'No matches in this shop. Try another word or clear your search.'}</output> : null}
          {matches.length ? (
            <div className="mt-5 grid grid-cols-2 gap-4 md:mt-10 md:grid-cols-3 md:gap-6 xl:grid-cols-4">
              {matches.map(({ product, blocked }) => <MakerProductCard key={product.id} product={product} blocked={blocked} />)}
            </div>
          ) : !products.length ? <p className="mt-6 text-[#465573]">There are no pieces from this maker in the shop yet.</p> : null}
          <p className="mt-8 flex items-start gap-3 rounded-[13px] bg-[#ECE3D2] p-4 text-sm leading-relaxed text-[#344361]">
            <ShieldCheck className="mt-0.5 size-[18px] shrink-0" aria-hidden="true" />
            <span>Hastabazaar reviews every seller before they can list. Something wrong with a piece? Open your order and choose <Link href="/account/orders" className="inline-flex min-h-11 items-center font-semibold text-[#A8232E] underline underline-offset-4 focus-visible:outline-[#14213D]">Get help</Link>.</span>
          </p>
          {reports && <ShopReport shopId={id}/>}
        </section>
        {hasStory && <section id="maker-story" aria-labelledby="maker-about" className={`${shell} scroll-mt-44 grid items-center gap-7 py-10 md:py-14 ${leadPhoto ? 'lg:grid-cols-2' : ''}`}>
          <div className="min-w-0">
            <h2 id="maker-about" className={sectionHeading}>Meet the maker</h2>
            {maker.businessDescription ? <p className="mt-4 max-w-3xl whitespace-pre-line text-[17px] leading-relaxed text-[#3C4B65]">{maker.businessDescription}</p> : null}
            {extras && (extras.craftExperience.length > 0 || extras.specialties) ? (
              <dl className="mt-4 grid items-stretch gap-3 sm:grid-cols-2">
                {extras.craftExperience.length ? (
                  <div className="rounded-[16px] border border-[#E4DACA] bg-white p-4">
                    <dt className="text-sm text-[#63584A]">Craft experience</dt>
                    {extras.craftExperience.map(entry => (
                      <dd key={`${entry.craft}:${entry.band}`} className="mt-2 text-sm font-bold">
                        {entry.craft} · {experienceLabels[entry.band]}
                      </dd>
                    ))}
                  </div>
                ) : null}
                {extras.specialties ? (
                  <div className="rounded-[16px] border border-[#E4DACA] bg-white p-4">
                    <dt className="text-sm text-[#63584A]">Specialties</dt>
                    <dd className="mt-2 whitespace-pre-wrap text-[15px] leading-snug">{extras.specialties}</dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2.5">
              {socialLinks.map(([network, url]) => (
                <a key={network} href={url} target="_blank" rel="noopener noreferrer" className={`${action} border border-[#D7C7AD] bg-white capitalize`}>
                  {network} <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
                </a>
              ))}
            </div>
          </div>
          {leadPhoto && <WorkshopPhoto photo={leadPhoto} makerName={displayName} zoom={zoom} lead />}
        </section>}
        {galleryPhotos.length || videos.length ? (
          <WorkshopGallery photos={galleryPhotos} videos={videos} cover={leadPhoto} makerName={displayName} zoom={zoom} />
        ) : null}

      </main>
      <SiteFooter />
    </>
  );
}

export const metadata = { title: 'Shop products and meet the maker' };
