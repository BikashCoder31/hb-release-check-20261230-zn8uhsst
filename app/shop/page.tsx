import { Fragment } from 'react';
import { filterLabel, filterLabelDefaults, quickFilterOrder } from '@/lib/catalog/display-options';
import { catalogueLabel, countLabel, withCounts } from '@/lib/catalog/filter-labels';
import { filterEntries, resolveShopSearch, values, type ShopSearchParams } from '@/lib/catalog/shop-search';
import { storefrontPage } from '@/lib/performance/runtime';
import { readStorefrontSections } from '@/lib/catalog/storefront-reads';
import { ComparePicker, ComparisonSummary } from '@/components/catalog/compare-picker';
import { arrangeOccasions } from '@/lib/catalog/gift-seasons';
import { listingOrderBlock } from '@/lib/catalog/order-availability';
import { GiftFinder } from '@/components/catalog/gift-finder';
import { nepalDayIso } from '@/lib/dates/nepal-calendar';
import { env } from 'cloudflare:workers';
import type { Metadata } from 'next';
import { storefrontPhoto } from '@/components/catalog/storefront-image';
import Link from 'next/link';
import { MessageCircle, PackageOpen, Search } from 'lucide-react';

import { CatalogueFilters } from '@/components/catalog/catalog-filters';
import { MobileCatalogFilters } from '@/components/catalog/mobile-catalog-filters';
import { ProductCardOrigin } from '@/components/catalog/product-card-origin';
import { StorefrontPrice } from '@/components/catalog/storefront-price';
import { SearchSuggestionField } from '@/components/catalog/search-suggestion-field';
import { ShopSort } from '@/components/catalog/shop-sort';
import { HomepageBanner } from '@/components/homepage/homepage-banner';
import { SiteFooter } from '@/components/layout/site-footer';
import { SiteHeader } from '@/components/layout/site-header';
import { queryFieldPresentation } from '@/lib/catalog/shop-query';
import { brandKey } from '@/lib/products/brand-names';
import { productSearchHref } from '@/lib/catalog/product-search';
import { companyPublicContacts } from '@/lib/content/company-details';
import { storefrontPreview } from '@/lib/seo/brand';
import { requireDatabase } from '@/lib/db/d1';
import {
  readPublishedPage,
  listPublishedSizes,
  listDiscoveryCounts,
  listPublishedBrands,
  listPublishedProducts,
  type PublicCatalogueFilters,
  type PublicProductRow,
} from '@/lib/db/repositories/products';
import { formatPaisaExact } from '@/lib/marketplace/money-display';
import { mediaFrameClass, mediaObjectClass, mediaSizes } from '@/lib/media/responsive-media';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ searchParams }: { searchParams: Promise<Record<string, unknown>> }): Promise<Metadata> {
  const description = 'Browse gifts and everyday finds from marketplace sellers. Read each listing for materials, origin and seller details.';
  const filtered = Object.keys(await searchParams).length > 0;
  return {
    alternates: { canonical: 'https://hastabazaar.com/shop' },
    robots: { index: !filtered, follow: !filtered },
    title: 'Shop products',
    description,
    ...storefrontPreview('/shop', 'Shop products · Hastabazaar', description),
  };
}

type TaxonomyOption = { total?: number; slug: string; nameEn: string; nameNe?: string | null };
type CatalogueSort = NonNullable<PublicCatalogueFilters['sort']>;
const sortOptions = new Set<CatalogueSort>(['relevance', 'newest', 'price-low', 'price-high', 'name']);
const shopShell = 'mx-auto w-[calc(100%-2rem)] max-w-[1264px] md:w-[calc(100%-6rem)]';
const chipClass = 'max-w-full wrap-anywhere inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full border px-3.5 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
const chipColour = (active: boolean) => active ? 'border-[#14213d] bg-[#14213d] text-white' : 'border-[#d9c8ae] bg-[#fffdf9] text-[#14213d] hover:border-primary';
const money = (paisa: number) => formatPaisaExact(paisa).replace(/\.00$/, '');

function shopHref(params: ShopSearchParams, key: string, next: readonly string[] = []) {
  const query = new URLSearchParams(filterEntries(params, [key]));
  for (const value of next) query.append(key, value);
  return query.size ? `/shop?${query}` : '/shop';
}

function HiddenFilters({ entries }: { entries: readonly [string, string][] }) {
  return entries.map(([name, value], index) => <input key={`${name}-${index}`} type="hidden" name={name} value={value} />);
}

// Existing hosted links with four or more plain selections get redirected
// to page 1. Submit the first page directly and never carry an older page.
function QuickFields({ entries, adding }: { entries: [string, string][]; adding?: string }) {
  const keys = entries.map(([key]) => key);
  if (adding) keys.push(adding);
  const firstPage = keys.length >= 4 && keys.every(key => key === 'category' || key === 'occasion');
  return <>
    {firstPage && <input type="hidden" name="page" value="1" />}
    <HiddenFilters entries={entries} />
  </>;
}

function QuickChange({ entries, className, children }: {
  entries: [string, string][];
  className: string;
  children: React.ReactNode;
}) {
  return (
    <form data-form-id="catalog.filters" action="/shop" method="get" className="min-w-0">
      <QuickFields entries={entries} />
      <button type="submit" className={className}>{children}</button>
    </form>
  );
}

function TaxonomyFilter({ name, label, options, selected, params }: {
  name: 'category' | 'occasion' | 'size' | 'brand' | 'material';
  label: string;
  options: readonly TaxonomyOption[];
  selected: readonly string[];
  params: ShopSearchParams;
}) {
  if (!options.length) return null;
  const addForm = 'quick-add-' + name;
  const others = filterEntries(params, [name]);
  const selections = selected.map((value): [string,string] => [name, value]);
  const active = options.filter(option => selected.includes(option.slug));
  const choiceClass = 'flex min-h-11 w-full cursor-pointer items-center wrap-anywhere rounded-lg px-2.5 text-left text-sm hover:bg-secondary focus-visible:outline-2 focus-visible:outline-primary';
  return (
    <details className="relative min-w-0">
      <summary className={`${chipClass} ${chipColour(active.length > 0)} max-w-full list-none wrap-anywhere [&::-webkit-details-marker]:hidden`}>
        {active[0]?.nameEn ?? label}{active.length > 1 ? ` +${active.length - 1}` : ''}
      </summary>
      {/* Add and remove choices only on submission. Crawlers and prefetchers
          should not walk every subset of a selection. The URL stays shareable. */}
      <form id={addForm} data-form-id="catalog.filters" action="/shop" method="get">
        <QuickFields entries={[...others, ...selections]} adding={name} />
      </form>
      <ul className="z-30 mt-2 max-h-56 w-52 max-w-[calc(100vw-3rem)] overflow-auto rounded-xl border border-[#e2d6c2] bg-[#fffdf9] p-1.5 shadow-lg sm:absolute">
        {options.map(option => (
          <li key={option.slug}>
            {selected.includes(option.slug) ? (
              <QuickChange className={choiceClass} entries={[...others, ...selections.filter(([, slug]) => slug !== option.slug)]}>
                {catalogueLabel(option)}<span className="ml-1 text-muted-foreground"> · Selected</span>
                <span className="sr-only">, remove filter</span>
              </QuickChange>
            ) : (
              <button type="submit" form={addForm} name={name} value={option.slug} className={choiceClass}>
                {catalogueLabel(option)}
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export default async function ShopPage({ searchParams }: { searchParams: Promise<ShopSearchParams> }) {
  const database = requireDatabase(env as unknown as { DB?: D1Database });
  const submitted = await searchParams;
  const manyFilters = values(submitted.category).length + values(submitted.occasion).length >= 4;
  return storefrontPage(database,'Shop',async speed=>{
  const search = await resolveShopSearch(database, submitted, speed, true);
  const { giftGuide, compare, ordersOpen, ideas } = search.display;
  const { categories, occasions, formState, formConfig, sizeFilters, brandFilters, discovery, filterDisplay, params,
    selectedMaterials, selectedSizes, selectedCategories, selectedOccasions, verifiedOrigin,
    priceCriteria, maximumPricePaisa, maximumPriceNpr, queryError, query, categoryPage,
    bannerId, catalogue, banners, collection, readyToDispatch, filterValues } = search;
  let { selectedBrands } = search;
  const occasionTitle = occasions.filter(item => selectedOccasions.includes(item.slug)).map(item => item.nameEn).join(', ');
  const sortValue = values(params.sort)[0] as CatalogueSort | undefined;
  const sort = sortValue && sortOptions.has(sortValue) ? sortValue : query ? 'relevance' : 'newest';
  const pageValue = Number(Array.isArray(params.page) ? params.page[0] : params.page);
  const page = Number.isInteger(pageValue) && pageValue > 0 ? Math.min(pageValue, 10_000) : 1;
  const pageSize = 20;
  const activeCount = selectedMaterials.length + Number(verifiedOrigin) + selectedBrands.length + selectedSizes.length + selectedCategories.length + selectedOccasions.length + Number(readyToDispatch)
    + Number(maximumPricePaisa !== undefined) + Number(priceCriteria.minimumPricePaisa !== undefined);
  const [{total,products}, giftOccasions, sizeCounts, brandCounts, counts] = await readStorefrontSections([
    async () => queryError ? {total:0,products:[]} : readPublishedPage(database, { ...filterValues, sort, page, limit: pageSize }, catalogue),
    async () => giftGuide && !queryError && !bannerId ? arrangeOccasions(database, occasions, catalogue.now) : undefined,
    async () => !sizeFilters || queryError ? [] : listPublishedSizes(database,filterValues,catalogue),
    async () => !brandFilters || queryError ? [] : listPublishedBrands(database,filterValues,catalogue),
    async () => !discovery || queryError ? undefined : listDiscoveryCounts(database, filterValues, catalogue),
  ]);
  selectedBrands=[...new Set(selectedBrands.map(value=>brandCounts.find(row=>brandKey(row.label)===brandKey(value))?.label??value))];
  params.brand=selectedBrands;
  const brandOptions = brandCounts.map(({label,total})=>({slug:label,nameEn:label+' ('+total+')'}));
  const sizeOptions = [...sizeCounts,...selectedSizes.filter(label=>!sizeCounts.some(row=>row.label===label)).map(label=>({label,total:0}))]
    .map(({label,total})=>({slug:label,nameEn:label+' ('+total+')'}));
  const filterCategories = withCounts(categories, counts?.categories);
  const filterOccasions = withCounts(occasions, counts?.occasions);
  const materialOptions = counts ? [...counts.materials,
    ...selectedMaterials.filter(label => !counts.materials.some(row => row.label === label)).map(label => ({label, total: 0}))]
    .map(({label, total}) => ({slug: label, nameEn: countLabel(label, total)})) : [];
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const alternatives = !verifiedOrigin && !selectedMaterials.length && !collection && !queryError && !products.length && (query || activeCount)
    ? await listPublishedProducts(database, {
        categorySlugs: selectedCategories, limit: 4,
        minimumPricePaisa: priceCriteria.minimumPricePaisa, maximumPricePaisa,
      }, catalogue) : [];
  const suggestedCategory = categories.find(category => category.slug === selectedCategories[0])
    ?? categories.find(category => category.nameEn === alternatives[0]?.categoryName);
  const words = query.split(/\s+/);
  const shorterQueries = [...new Set([words.slice(0, 2).join(' '), words.at(-1) ?? ''])]
    .filter(candidate => candidate.length > 1 && candidate !== query);
  const searchField = queryFieldPresentation('catalog.filters', formConfig, 'q', { label: 'Search the shop', placeholder: 'Search within these filters…' });
  const suggestionFilters = new URLSearchParams(filterEntries(params, ['q', 'sort'])).toString();
  const categoryField = queryFieldPresentation('catalog.filters', formConfig, 'category', { label: 'Category' });
  const occasionField = queryFieldPresentation('catalog.filters', formConfig, 'occasion', { label: 'Occasion' });
  const sortField = queryFieldPresentation('catalog.filters', formConfig, 'sort', { label: 'Sort' });
  const labels = filterDisplay?.labels ?? filterLabelDefaults;
  const searchLabel = filterLabel(labels, 'q', false, searchField.label);
  const quickFilters = {
    ready: (
      ordersOpen && <QuickChange entries={filterEntries({ ...params, ready: readyToDispatch ? undefined : '1' })}
        className={`${chipClass} ${chipColour(readyToDispatch)}`}>
        {countLabel(labels.ready.en, counts?.ready)}{readyToDispatch ? <span className="sr-only"> · Selected, remove filter</span> : null}
      </QuickChange>
    ),
    verifiedOrigin: (
      counts && <QuickChange entries={filterEntries({ ...params, verifiedOrigin: verifiedOrigin ? undefined : '1' })}
        className={`${chipClass} ${chipColour(verifiedOrigin)}`}>
        {countLabel(labels.verifiedOrigin.en, counts.verifiedOrigin)}
        {verifiedOrigin && <span className="sr-only"> · Selected, remove filter</span>}
      </QuickChange>
    ),
    price: (
      <details className="relative min-w-0 max-w-full">
        <summary className={`${chipClass} ${chipColour(maximumPricePaisa !== undefined)} list-none [&::-webkit-details-marker]:hidden`}>
          {maximumPricePaisa === undefined ? labels.price.en : `Up to ${money(maximumPricePaisa)}`}
        </summary>
        <form data-form-id="catalog.filters" action="/shop" method="get" className="z-30 mt-2 w-48 max-w-[calc(100vw-3rem)] space-y-2 rounded-xl border border-[#e2d6c2] bg-[#fffdf9] p-3 shadow-lg sm:absolute">
          <HiddenFilters entries={filterEntries(params, ['maxPrice'])} />
          <label htmlFor="quick-max-price" className="block text-sm font-semibold wrap-anywhere">{labels.maxPrice.en}</label>
          <input id="quick-max-price" name="maxPrice" type="number" min="0" max="1000000000" step="0.01" inputMode="decimal"
            defaultValue={maximumPriceNpr} className="min-h-11 w-full rounded-lg border bg-white px-2" />
          <button type="submit" className="min-h-11 w-full rounded-lg bg-[#14213d] px-3 text-sm font-semibold text-white">Apply price</button>
          {maximumPricePaisa !== undefined ? <Link prefetch={false} rel="nofollow" href={shopHref(params, 'maxPrice')} className="inline-flex min-h-11 items-center text-sm text-primary underline">Clear price</Link> : null}
        </form>
      </details>
    ),
    category: <TaxonomyFilter name="category" label={filterLabel(labels, 'category', false, categoryField.label)} options={filterCategories} selected={selectedCategories} params={params} />,
    brand: <TaxonomyFilter name="brand" label={labels.brand.en} options={brandOptions} selected={selectedBrands} params={params} />,
    material: <TaxonomyFilter name="material" label={labels.material.en} options={materialOptions} selected={selectedMaterials} params={params} />,
    size: <TaxonomyFilter name="size" label={labels.size.en} options={sizeOptions} selected={selectedSizes} params={params} />,
    occasion: <TaxonomyFilter name="occasion" label={filterLabel(labels, 'occasion', false, occasionField.label)} options={filterOccasions} selected={selectedOccasions} params={params} />,
  };
  return (
    <div className="min-h-screen bg-[#f5efe3] text-[#14213d]">
      <SiteHeader />
      <main tabIndex={-1} id="main-content" className={`${shopShell} space-y-5 pb-16 pt-6 sm:pt-9`}>
        {!bannerId && banners.length ? <section aria-label="Category banners" className="grid gap-4">
          {banners.map(slide => <HomepageBanner key={slide.id} slide={slide} />)}
        </section> : null}
        {collection ? <header className="space-y-2">
          <Link href="/" className="inline-flex min-h-11 items-center text-sm font-semibold underline">Back to homepage</Link>
          {collection.campaign?.type === 'sponsored' ? <p><span className="rounded-md bg-[#f3e4c3] px-2 py-1 text-xs font-semibold text-[#654819]">Sponsored</span></p> : null}
          <h1 className="wrap-break-word font-heading text-4xl font-semibold">
            {[collection.headingLead, collection.highlightedPhrase, collection.headingTail].filter(Boolean).join(' ')}
          </h1>
          <p className="text-muted-foreground">{collection.body}</p>
        </header> : null}
        {(query || collection || !total) && occasionTitle && <p className="font-semibold">{filterLabel(labels, 'occasion', false, occasionField.label)} · {occasionTitle}</p>}
        <search aria-label={searchLabel} className="max-w-[55rem]">
          <form data-form-id="catalog.filters" action="/shop" method="get"
            className="flex min-h-14 items-center gap-2 rounded-2xl border border-[#d9c8ae] bg-[#fffdf9] p-1.5 pl-3 focus-within:border-[#14213d] focus-within:ring-2 focus-within:ring-[#14213d]/15 sm:gap-3 sm:pl-5">
            <HiddenFilters entries={filterEntries(params, ['q'])} />
            <Search className="size-5 shrink-0 text-[#675b4e]" aria-hidden="true" />
            <SearchSuggestionField key={JSON.stringify([query,suggestionFilters])} filters={suggestionFilters} id="shop-results-search" initialQuery={query} label={searchLabel}
              placeholder={searchField.placeholder} helpId={searchField.helpText ? 'shop-results-search-help' : undefined}
              className="min-h-11 w-full border-0 bg-transparent p-0 text-base text-[#14213d] placeholder:text-muted-foreground focus-visible:ring-0" />
            <button type="submit" className="min-h-11 shrink-0 rounded-xl bg-[#a8232e] px-3.5 text-sm font-semibold text-white hover:bg-[#8f1b25] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Search</button>
          </form>
          {searchField.helpText ? <p id="shop-results-search-help" className="mt-1 text-sm text-muted-foreground">{searchField.helpText}</p> : null}
        </search>
        {!ordersOpen && (
          <p className="text-sm font-semibold">
            New orders are paused. You can still browse and save items.
            {readyToDispatch && <Link prefetch={false} rel="nofollow" className="ml-2 inline-flex min-h-11 items-center underline" href={shopHref(params, 'ready')}>Clear the dispatch filter</Link>}
          </p>
        )}
        {compare && <ComparisonSummary/>}
        {giftGuide && giftOccasions ? (
          <GiftFinder {...giftOccasions} guide={giftGuide} ideas={ideas} ordersOpen={ordersOpen} categories={categories} occasions={occasions} today={nepalDayIso(catalogue.now)} />
        ) : null}
        {queryError ? <p role="alert" className="rounded-xl border border-destructive p-4 text-sm text-destructive">{queryError} <Link href="/shop" className="inline-flex min-h-11 items-center font-semibold underline">Clear all filters</Link></p> : null}

        {!queryError && (
            <div aria-label="Quick filters" className="flex flex-wrap items-start gap-2">
              {(filterDisplay?.order ?? quickFilterOrder).map(key => (
                <Fragment key={key}>{quickFilters[key]}</Fragment>
              ))}
              <MobileCatalogFilters chip activeCount={activeCount}>
                <CatalogueFilters filterDisplay={filterDisplay} query={query} categories={filterCategories} occasions={filterOccasions}
                  discovery={counts && {verifiedOrigin, verifiedCount: counts.verifiedOrigin, readyCount: counts.ready}}
                  materials={materialOptions} selectedMaterials={selectedMaterials} selectedCategories={selectedCategories}
                  selectedOccasions={selectedOccasions} sort={sort} config={formConfig} unavailable={formState.unavailable}
                  brands={brandOptions} selectedBrands={selectedBrands}
                  bannerId={collection?.id} sizes={sizeOptions} selectedSizes={selectedSizes}
                  minimumPriceNpr={priceCriteria.minimumPriceNpr} shopperFilters={{ maximumPriceNpr, readyToDispatch, ordersOpen }}
                  idPrefix="full-catalogue" presentation="sheet" />
              </MobileCatalogFilters>
            </div>
        )}
        {!queryError && !products.length && (query || activeCount) && !collection ? (
          <>
            <section className="max-w-[55rem] space-y-4 rounded-2xl border border-[#e2d6c2] bg-[#fffdf9] p-5 sm:p-8">
              <h1 className="wrap-break-word font-heading text-3xl font-semibold">{query ? `No results for “${query}”` : 'No products match these filters'}</h1>
              {verifiedOrigin && <Link prefetch={false} rel="nofollow" href={shopHref(params,'verifiedOrigin')} className="inline-flex min-h-11 max-w-full wrap-anywhere items-center font-semibold underline">Clear {labels.verifiedOrigin.en}</Link>}
              {selectedMaterials.length>0 && <Link prefetch={false} rel="nofollow" href={shopHref(params,'material')} className="inline-flex min-h-11 max-w-full wrap-anywhere items-center font-semibold underline">Clear {labels.material.en}</Link>}
              {selectedBrands.length>0&&<Link prefetch={false} rel="nofollow" href={shopHref(params,'brand')} className="inline-flex min-h-11 max-w-full wrap-anywhere items-center font-semibold underline">Clear {labels.brand.en}</Link>}
              {selectedSizes.length>0&&<Link prefetch={false} rel="nofollow" href={shopHref(params,'size')} className="inline-flex min-h-11 max-w-full wrap-anywhere items-center font-semibold underline">Clear {labels.size.en}</Link>}
              <p className="text-[#46536f]">Try fewer words, or browse one of these:</p>
              <div className="flex flex-wrap gap-2">
                {shorterQueries.map(candidate => <Link key={candidate} href={shopHref({}, 'q', [candidate])} className={`${chipClass} ${chipColour(false)} wrap-break-word`}>{candidate}</Link>)}
                {suggestedCategory ? <Link href={shopHref({}, 'category', [suggestedCategory.slug])} className={`${chipClass} ${chipColour(false)}`}>All {suggestedCategory.nameEn.toLowerCase()}</Link> : null}
                <Link href="/shop" className={`${chipClass} ${chipColour(false)}`}>Browse all products</Link>
              </div>
              <p className="flex flex-wrap items-center gap-2 rounded-xl bg-[#f5efe3] p-3 text-sm text-[#46536f]">
                <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
                <span>Looking for something specific? <a href={companyPublicContacts.whatsappUrl} target="_blank" rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center font-semibold text-[#a8232e] underline">Ask us on WhatsApp</a> and we’ll help you look.</span>
              </p>
            </section>
            {alternatives.length ? <section aria-label="You might like" className="space-y-4"><h2 className="text-lg font-semibold">You might like</h2><ShopProductGrid products={alternatives} compare={compare} ordersOpen={ordersOpen}/></section> : null}
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                {!collection ? <h1 className="wrap-break-word font-heading text-3xl font-semibold tracking-tight sm:text-[2rem]">
                  {query ? `“${query}” · ${total} ${total === 1 ? 'result' : 'results'}` : [categoryPage?.nameEn, occasionTitle].filter(Boolean).join(' · ') || 'Shop all'}
                </h1> : null}
                {query && products[0]?.hasDirectMatch === 0 ?
                  <output className="mt-2 block text-base">No exact match. Here are the closest products.</output> : null}
                {(!query || collection) && !queryError ? <p className="text-sm text-[#46536f]">{total} {total === 1 ? 'product' : 'products'}</p> : null}
              </div>
              <ShopSort entries={filterEntries(params, ['sort'])} value={sort} {...sortField} label={filterLabel(labels, 'sort', false, sortField.label)} />
            </div>
            {products.length ? <ShopProductGrid showOrigin={Boolean(counts && verifiedOrigin)} showMaterials={Boolean(counts && selectedMaterials.length)} products={products} compare={compare} ordersOpen={ordersOpen} sponsored={collection?.campaign?.type === 'sponsored'} /> : !queryError ? (
              <div className="rounded-2xl border border-[#e2d6c2] bg-[#fffdf9] px-6 py-14 text-center">
                <PackageOpen className="mx-auto size-10 text-primary" aria-hidden="true" />
                <h2 className="mt-4 font-heading text-2xl">{collection ? 'No products match these filters' : 'The first collection is being prepared'}</h2>
                {collection ? <Link href={shopHref({}, 'banner', [collection.id])} className="inline-flex min-h-11 items-center font-semibold underline">Clear collection filters</Link> : <p className="mx-auto mt-3 max-w-lg text-muted-foreground">Published products will appear here.</p>}
              </div>
            ) : null}
          </>
        )}
        {totalPages > 1 ? <nav aria-label="Product pages" className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <PageLink page={safePage - 1} disabled={safePage <= 1} params={params}>Previous</PageLink>
          <span className="text-sm text-muted-foreground">Page {safePage} of {totalPages}</span>
          <PageLink page={safePage + 1} disabled={safePage >= totalPages} params={params}>Next</PageLink>
        </nav> : null}
      </main>
      <SiteFooter />
    </div>
  );
  }, manyFilters);
}

function ShopProductGrid({ products, sponsored = false, compare, ordersOpen, showOrigin, showMaterials }: {
  showOrigin?: boolean; showMaterials?: boolean;
  products: readonly PublicProductRow[]; sponsored?: boolean; compare: boolean; ordersOpen: boolean;
}) {
  const firstPhoto = products.findIndex(product => product.primaryMediaId);
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-6 md:gap-x-5 lg:grid-cols-4">
      {products.map((product, index) => {
        const blocked = listingOrderBlock(product, ordersOpen);
        const ready = !blocked && !product.madeToOrder && product.preparationDays === 0;
        return (
          <div key={product.id} className="min-w-0">
          <Link href={productSearchHref(product.slug, product.matchedColour?.id, product.matchedSizeOffer, product.matchedSizes)} prefetch={false} className="group block min-w-0 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary">
            <div data-media-frame="cover" className={mediaFrameClass('cover', 'aspect-square rounded-[14px] border border-[#e2d6c2] bg-[#fffdf9]')}>
              {product.primaryMediaId ? (
                // eslint-disable-next-line @next/next/no-img-element -- Responsive sources must pass through the original media access checks.
                <img {...storefrontPhoto(`/api/product-media/${product.primaryMediaId}`, 'card')} alt={product.nameEn} data-media-mode="cover" width={720} height={720}
                  loading={index === firstPhoto ? 'eager' : 'lazy'} fetchPriority={index === firstPhoto ? 'high' : 'auto'} sizes={mediaSizes.shopGrid} className={mediaObjectClass('cover', 'transition-transform duration-300 group-hover:scale-[1.035] motion-reduce:transition-none')} />
              ) : <div className="flex h-full flex-col items-center justify-center gap-2 p-2 text-center text-muted-foreground">
                <PackageOpen className="size-7" aria-hidden="true" /><span className="text-xs">{product.matchedColour ? 'No photo for this colour' : 'Photo coming soon'}</span>
              </div>}
              {ready ? <span className="absolute left-2 top-2 max-w-[calc(100%-1rem)] rounded-full bg-[#e0eee5] px-2 py-1 text-xs font-semibold leading-tight text-[#1f664b]">Ready to dispatch</span> : null}
            </div>
            {sponsored ? <span className="mt-2 inline-block text-xs font-semibold text-[#654819]">Sponsored</span> : null}
            <p className="mt-2.5 wrap-break-word text-[15px] font-semibold leading-snug">{product.nameEn}{product.matchedColour ? ' · ' + product.matchedColour.label : ''}</p>
            <p className="mt-0.5 wrap-break-word text-sm text-[#675b4e]">
              {product.participationRoute === 'managed_maker' ? <>
                Supplied by {product.makerName ?? product.tradingName}
                <span className="block">{product.legalSellerName ? `Sold and invoiced by ${product.legalSellerName}` : 'Seller and invoice identity require review'}</span>
              </> : <><span className="sr-only">Sold by </span>{product.tradingName}<span className="sr-only"> · Through Hastabazaar</span></>}
            </p>
            <ProductCardOrigin value={product.originDisclosure} verified={showOrigin && product.originEvidenceStatus === 'verified'} />
            <p className="mt-2 font-semibold">{product.pricePaisa === null ? 'Price unavailable'
              : <StorefrontPrice pricePaisa={product.pricePaisa} originalPaisa={product.compareAtPricePaisa} from={product.priceFrom} />}</p>
            {showMaterials && product.materials && <p className="mt-1 text-sm wrap-anywhere">Checked materials · {product.materials}</p>}
            {blocked && <p className="mt-1 text-xs text-[#675b4e]">{blocked}</p>}
          </Link>
          {compare && <ComparePicker slug={product.slug} name={product.nameEn}/>}
          </div>
        );
      })}
    </div>
  );
}

function PageLink({ page, disabled, params, children }: { page: number; disabled: boolean; params: ShopSearchParams; children: React.ReactNode }) {
  const style = 'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold';
  return disabled ? <span aria-disabled="true" className={`${style} text-muted-foreground opacity-50`}>{children}</span>
    : <Link prefetch={false} rel="nofollow" href={shopHref(params, 'page', [String(page)])} className={`${style} bg-[#fffdf9] hover:bg-muted`}>{children}</Link>;
}
