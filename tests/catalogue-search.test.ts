import assert from 'node:assert/strict';
import { hasStorefrontContent } from '../scripts/deployment/check-storefront.mjs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { filteredSuggestions } from '../lib/catalog/filtered-suggestions';
import { restoreSelection, selectionSummary } from '../lib/products/buyer-offer-selection';
import { productSearch, productSearchHref } from '../lib/catalog/product-search';
import { readSearchSuggestions } from '../lib/catalog/search-suggestions';
import { countPublishedProducts, listHomepageLatestProducts, listPublishedProducts, listPublishedSizes, readPublishedPage } from '../lib/db/repositories/products';
import { listPublishedProductsByMaker, listWishlist, setWishlistItem } from '../lib/db/repositories/customers';
import { resolveRecentlyViewedProducts } from '../lib/db/repositories/recently-viewed';
import { holidaySellersSql, saveShopHoliday } from '../lib/sellers/holiday-mode';
import { productStructuredData } from '../lib/seo/discovery';
import { PublicCatalogueRequest } from '../lib/products/public-catalogue-query';
import { maxBrandLength } from '../lib/products/brand-names';
import { VARIANT_PRICING_CAPABILITY } from '../lib/products/variant-pricing';
import { publishedOfferFixture } from './helpers/public-offer-fixture';

const bindings = { DB: undefined as D1Database | undefined };
Object.assign(globalThis, { catalogueSearchBindings: bindings, React });
registerHooks({ resolve(specifier, context, next) {
  const stubs: Record<string, string> = {
    'cloudflare:workers': 'export const env = globalThis.catalogueSearchBindings',
    'next/link': 'export default function Link({prefetch,...props}){return globalThis.React.createElement("a",props)}',
    'next/image': 'export default function Image({unoptimized,fill,priority,...props}){return globalThis.React.createElement("img",props)}',
    '@/components/layout/site-header': 'export function SiteHeader(){return null}',
    '@/components/layout/site-footer': 'export function SiteFooter(){return null}',
    '@/components/homepage/homepage-banner': 'export function HomepageBanner(){return null}',
  };
  if (stubs[specifier]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]), shortCircuit: true };
  return next(specifier, context);
} });

async function shopHtml(db: D1Database, q: string, criteria: Record<string, string | string[]> = {}) {
  const { default: Shop } = await import('../app/shop/page');
  bindings.DB = db;
  try {
    return renderToStaticMarkup(await Shop({ searchParams: Promise.resolve({ q, ...criteria }) }));
  } finally {
    bindings.DB = undefined;
  }
}

void test('compound names have the same ranking, suggestions, clamped pages and image priority', async () => {
  const f = await publishedOfferFixture({ colours: true });
  try {
    const db = Object.create(f.db) as D1Database;
    const reads: string[] = [];
    db.prepare = sql => { reads.push(sql); return f.db.prepare(sql); };
    const catalogue = new PublicCatalogueRequest(db);
    await catalogue.read(db);
    for (const [index, title] of ['Hand bag', 'HAND-BAG', 'Little handbag', 'Hand painted gift bag'].entries()) {
      const id = 'bag-' + index;
      f.sqlite.prepare(`INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,
        inventory_quantity,producer,materials,status,created_at,updated_at,published_at)
        VALUES(?,'registered','cups',?,?,?,'Fictional accessory',20000,1,'Maker','Cotton','published',1,1,?)`)
        .run(id, id, id, title, index);
      for (const [order, mime] of ['video/mp4', 'image/webp'].entries()) {
        const mediaId = id + '-media-' + order;
        f.sqlite.prepare(`INSERT INTO product_media(id,product_id,object_key,original_name,mime_type,
          size_bytes,alt_en,sort_order,created_at) VALUES(?,?,?,'fixture',?,100,'Fictional media',?,1)`)
          .run(mediaId, id, 'private/' + mediaId, mime, order);
      }
    }
    const expected = ['bag-1', 'bag-0', 'bag-2', 'bag-3'];
    for (const query of ['handbag', 'Hand Bag', 'HAND-BAG', '  hand   bag ']) {
      const filters = { query, sort: 'relevance' as const };
      reads.length = 0;
      const suggestions = await readSearchSuggestions(db, query);
      assert.equal(reads.length, 1);
      assert.deepEqual(suggestions.filter(item => item.kind === 'product').map(item => item.href),
        expected.map(id => '/products/' + id));
      assert.equal(suggestions[0].imageId, 'bag-1-media-1');
      reads.length = 0;
      const first = await readPublishedPage(db, { ...filters, limit: 2 }, catalogue);
      assert.equal(reads.length, 1, 'The count and first page share a single query');
      assert.equal(first.total, expected.length);
      assert.deepEqual(first.products.map(row => row.id), expected.slice(0, 2));
      assert.equal(first.products[0].primaryMediaId, 'bag-1-media-1');
      const last = await readPublishedPage(db, { ...filters, limit: 2, page: 10000 }, catalogue);
      assert.deepEqual(last.products.map(row => row.id), expected.slice(2));
      assert.equal(last.total, await countPublishedProducts(db, filters, catalogue));
      assert.deepEqual((await listPublishedProducts(db, filters, catalogue)).map(row => row.id), expected);
    }
    const html = await shopHtml(db, 'hand-bag');
    assert.equal(html.match(/loading="eager"/g)?.length, 1);
    assert.equal(html.match(/<img[^>]*fetchPriority="high"/gi)?.length, 1);
    assert.equal(html.match(/loading="lazy"/g)?.length, 3);
    assert.doesNotMatch(html, /-media-0/);
    assert.match(html,/Find a gift/);
    const { saveControl } = await import('../lib/control-centre/management');
    await saveControl(f.db, 'reviewer', {
      key:'gifts', rule:{ mode:'off', shops:[], checks:[] }, revision:null,
      starts:null, currentStart:null, reason:'Use the standard shop search',
    });
    const ordinary = await shopHtml(db, 'hand-bag');
    assert.doesNotMatch(ordinary,/Find a gift/);
    assert.match(ordinary,/\/products\/bag-1/);
  } finally { f.dispose(); }
});

void test('a search opens the published colour and filters price and stock for that colour only', async () => {
  const f = await publishedOfferFixture({ colours: true });
  try {
    const db = Object.create(f.db) as D1Database;
    const reads: string[] = [];
    db.prepare = sql => { reads.push(sql); return f.db.prepare(sql); };
    Object.assign(db, { [VARIANT_PRICING_CAPABILITY]: true });
    const catalogue = new PublicCatalogueRequest(db);
    const [full] = await listPublishedProducts(db, {}, catalogue);
    const blue = full.offerSet!.offers.find(row => row.id === 'medium')!;
    const red = full.offerSet!.offers.find(row => row.id === 'large')!;
    assert.ok(blue.pricePaisa < red.pricePaisa);
    for (const query of ['Indigo', 'cup indigo', 'INDIGO cup']) {
      const filters = { query, sort: 'price-low' as const, maximumPricePaisa: blue.pricePaisa };
      reads.length = 0;
      const page = await readPublishedPage(db, filters, catalogue);
      assert.equal(page.total, 1);
      assert.ok(reads.length <= 6, 'The page and offers use bounded reads after the request policy');
      const [product] = page.products;
      assert.deepEqual(product.matchedColour, { id: 'indigo', label: 'Indigo' });
      assert.equal(product.primaryMediaId, 'medium-photo');
      assert.equal(product.pricePaisa, blue.pricePaisa);
      assert.equal(product.inventoryQuantity, 5);
      const expected = '/products/' + f.slug + '?colour=indigo';
      assert.equal(productSearchHref(product.slug, product.matchedColour?.id), expected);
      const [suggestion] = await readSearchSuggestions(db, query);
      assert.equal(suggestion.href, expected);
      assert.equal(suggestion.imageId, product.primaryMediaId);
      assert.match(suggestion.label, /Indigo/);
      assert.equal(await countPublishedProducts(db, filters, catalogue), page.total);
    }
    const html = await shopHtml(db, 'indigo cup');
    assert.ok(html.includes('/products/' + f.slug + '?colour=indigo'));
    assert.match(html, /Fictional new cup · Indigo/);
    assert.match(html, /\/api\/product-media\/medium-photo/);
    assert.doesNotMatch(html, /large-photo|Private review note|stockIntent/);
    const overBudget = await shopHtml(db, 'indigo cup', { maxPrice: String(blue.pricePaisa / 100 - 1) });
    assert.match(overBudget, /No results for/);
    assert.ok(!overBudget.includes('/products/' + f.slug), 'Related products must respect the customer price limit');
    const inBudget = await shopHtml(db, 'unmatchedword', { maxPrice: String(blue.pricePaisa / 100) });
    assert.match(inBudget, /You might like/);
    assert.ok(inBudget.includes('/products/' + f.slug));
    const filters = { query: 'Brick Red cup', maximumPricePaisa: blue.pricePaisa };
    assert.equal(await countPublishedProducts(db, filters, catalogue), 0);
    assert.deepEqual((await readPublishedPage(db, filters, catalogue)).products, []);
    const [brick] = await listPublishedProducts(db, { query: 'cup brick-red' }, catalogue);
    assert.equal(brick.matchedColour?.id, 'brick-red');
    assert.equal(brick.inventoryQuantity, 2);
    assert.equal(brick.pricePaisa, red.pricePaisa);
    assert.equal(brick.primaryMediaId, 'large-photo');
    for (const query of ['cup not-a-match indigo', 'private review note', 'medium-photo', 'medium', '%_', 'indig']) {
      assert.equal(await countPublishedProducts(db, { query }, catalogue), 0);
      assert.deepEqual(await readSearchSuggestions(db, query), []);
    }
    f.sqlite.prepare("UPDATE products SET status='archived' WHERE id=?").run(f.productId);
    assert.deepEqual(await readSearchSuggestions(db, 'Indigo'), []);
    assert.equal((await readPublishedPage(db, { query: 'indigo' }, catalogue)).total, 0);
  } finally { f.dispose(); }
});

void test('Shop, suggestions and both detail prices keep the filtered size without choosing a colour', async t => {
  const f = await publishedOfferFixture({ colours: true, sharedMedium: true });
  t.after(() => f.dispose());
  const [item] = await listPublishedProducts(f.db, { sizes: ['Medium'], sort: 'price-low' });
  const set = item.offerSet!;
  assert.equal(set.display.pricePaisa, 60000);
  assert.equal(item.pricePaisa, 80000);
  const href = productSearchHref(item.slug, item.matchedColour?.id, item.matchedSizeOffer, item.matchedSizes);
  assert.equal(href, '/products/' + item.slug + '?size=size%2Fmedium');
  assert.ok((await shopHtml(f.db, '', { size: 'Medium' })).includes('href="' + href + '"'));
  const [suggestion] = await filteredSuggestions(f.db, new URLSearchParams({q: 'cup', size: 'Medium'}));
  assert.equal(suggestion.href, href);
  const size = new URL(href, 'https://example.test').searchParams.get('size')!;
  const state = restoreSelection(set, { size });
  assert.deepEqual(Object.keys(state.choices), ['size']);
  const summary = selectionSummary(set, state);
  assert.equal(summary.selected, null);
  assert.equal(summary.display.pricePaisa, item.pricePaisa);
  assert.equal(summary.display.maximumPricePaisa, item.maximumPricePaisa);
  assert.equal(summary.nextAxis?.id, 'colour');
  const { PhoneProductSummary, ProductOfferPrice, ProductOfferProvider } =
    await import('../components/catalog/product-offer-selection');
  const detail = {
    productId: item.id, offerSet: set, initialSize: size,
    children: [
      React.createElement(PhoneProductSummary, { ...item, name: item.nameEn, key: 'phone', pricePaisa: 60000 }),
      React.createElement(ProductOfferPrice, { ...item, key: 'price', pricePaisa: 60000 }),
    ],
  };
  const html = renderToStaticMarkup(React.createElement(ProductOfferProvider, detail));
  assert.ok((html.match(/800/g) ?? []).length >= 2);
  assert.doesNotMatch(html, /NPR 600/);
});

void test('a shop break updates ready counts, size filters and public lists without changing prices or physical stock', async t => {
  const f = await publishedOfferFixture({ colours: true, packSizes: true });
  t.after(() => f.dispose());
  const { db, sqlite, productId } = f;
  const owner = { sellerId: 'registered', userId: 'registered-owner', authSubject: 'registered-owner' };
  sqlite.prepare('UPDATE products SET made_to_order=0,preparation_days=0 WHERE id=?').run(productId);
  const query = 'indigo cup';
  const filters = { query, sizes: ['Medium'] };
  const ready = { ...filters, readyToDispatch: true };
  const request = new PublicCatalogueRequest(db);
  const [before] = await listPublishedProducts(db, ready, request);
  assert.equal(before.purchasable, true);
  assert.equal(before.inventoryQuantity, 5);
  assert.equal(await countPublishedProducts(db, ready, request), 1);
  const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + holidaySellersSql(db)).all();
  assert.ok(plan.some(row => String(row.detail).includes('SEARCH marketplace_settings USING INDEX')));
  const paused = await saveShopHoliday(db, owner, { sellerId: owner.sellerId, paused: true, revision: null });
  assert.equal(await countPublishedProducts(db, ready, request), 0);
  assert.equal((await readPublishedPage(db, ready, request)).total, 0);
  assert.deepEqual(await listPublishedProducts(db, ready, request), []);
  assert.deepEqual(await listPublishedSizes(db, { query, readyToDispatch: true }), []);
  assert.equal(await countPublishedProducts(db, filters, request), 1);
  const page = await readPublishedPage(db, filters, request);
  const [item] = page.products;
  assert.equal(item.pricePaisa, before.pricePaisa);
  assert.equal(item.inventoryQuantity, before.inventoryQuantity);
  assert.equal(item.canSaveToCart, true);
  const schema = productStructuredData({ ...item, media: [] }, { count: 0, average: null });
  assert.equal(schema.offers?.availability, 'https://schema.org/OutOfStock');
  const { PhoneProductSummary, ProductOfferPrice, ProductOfferProvider } =
    await import('../components/catalog/product-offer-selection');
  const detail = {
    productId, offerSet: item.offerSet, initialOfferId: 'medium',
    children: [
      React.createElement(PhoneProductSummary, { ...item, name: item.nameEn, key: 'phone' }),
      React.createElement(ProductOfferPrice, { ...item, key: 'price' }),
    ],
  };
  const status = renderToStaticMarkup(React.createElement(ProductOfferProvider, detail));
  assert.equal(status.match(/Shop on a break/g)?.length, 2);
  assert.doesNotMatch(status, /Available to order|available for this option/);
  assert.match(await shopHtml(db, query), /Shop on a break/);
  const now = Date.now();
  await setWishlistItem(db, { userId: owner.userId, productId, saved: true, now });
  for (const rows of [page.products, await listPublishedProductsByMaker(db, owner.sellerId),
    await listWishlist(db, owner.userId), await listHomepageLatestProducts(db),
    await resolveRecentlyViewedProducts(db, { productIds: [productId], now, policy: { maxItems: 12, retentionDays: 90 } })]) {
    assert.equal(rows[0]?.shopPaused, true);
    assert.equal(rows[0]?.purchasable, false);
  }
  await saveShopHoliday(db, owner, { sellerId: owner.sellerId, paused: false, revision: paused.revision });
  assert.equal(await countPublishedProducts(db, ready, request), 1);
  assert.equal((await readPublishedPage(db, ready, request)).products[0].purchasable, true);
  assert.deepEqual((await listPublishedSizes(db, { query, readyToDispatch: true })).map(row => row.label), ['Medium']);
  assert.doesNotMatch(await shopHtml(db, query), /Shop on a break/);
});

void test('one Shop render keeps simultaneous reads bounded on plain and shared filter pages', async t => {
  const f = await publishedOfferFixture({ colours: true, brand: 'Sample kiln' });
  t.after(f.dispose);
  let active = 0, peak = 0, total = 0;
  const measured = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, {
    get(target, key) {
      if (key === 'bind') return (...args: unknown[]) => measured(target.bind(...args));
      const method = Reflect.get(target, key);
      if (key !== 'all' && key !== 'first' && key !== 'raw') return method;
      return async (...args: unknown[]) => {
        total++;
        peak = Math.max(peak, ++active);
        try {
          return await method.apply(target, args);
        } finally {
          active--;
        }
      };
    },
  });
  const db = Object.create(f.db) as D1Database;
  db.prepare = sql => measured(f.db.prepare(sql));
  for (const [label, criteria] of [
    ['plain', {}],
    ['filtered', { category: 'fictional-cups', brand: 'Sample kiln', size: 'Medium', maxPrice: '100000' }],
  ] as const) {
    peak = total = 0;
    const html = await shopHtml(db, '', criteria);
    t.diagnostic(`${label} Shop page made ${total} reads, peak ${peak} outstanding`);
    assert.match(html, /Fictional new cup/);
    assert.equal(active, 0);
    assert.ok(peak > 0 && peak <= 4, 'Leave database capacity for the rest of the site');
  }
});

void test('isolated Shop bursts keep filtered results separate and finish all visitors', async t => {
  const f = await publishedOfferFixture({ colours: true, brand: 'Sample kiln' });
  t.after(f.dispose);
  const { default: Shop } = await import('../app/shop/page');
  const { metrics } = await import('../lib/performance/metrics');
  bindings.DB = f.db;
  try {
    for (const count of [1, 5, 10, 20, 40]) {
      const started = performance.now();
      const before = metrics(f.db).joined;
      const requests = await Promise.all(Array.from({length:count}, async (_, index) => {
        const matches = index % 2 === 0;
        const criteria = matches
          ? { category:'fictional-cups', brand:'Sample kiln', size:'Medium', maxPrice:'100000' }
          : { q:'zzqqxxnomatch' };
        const html = renderToStaticMarkup(await Shop({searchParams:Promise.resolve(criteria)}));
        // A no-result page deliberately lists alternatives below its own heading.
        const results=html.split('<section aria-label="You might like"')[0];
        assert.equal(results.includes('Fictional new cup'),matches);
        assert.equal(results.includes('No results for “zzqqxxnomatch”'),!matches);
        return Math.ceil(performance.now()-started);
      }));
      const state = metrics(f.db);
      assert.equal(state.busy,0);
      assert.equal(state.peak,Math.min(2,count));
      const times=requests.sort((a,b)=>a-b);
      t.diagnostic(`${count} Shop visitors, p95 ${times[Math.ceil(count*.95)-1]} ms, ${state.joined-before} shared reads`);
    }
  } finally { bindings.DB = undefined; }
});

void test('quick filters add choices only on submission and removal keeps the other choices', async t => {
  const f = await publishedOfferFixture({ colours: true, brand: 'Sample kiln' });
  t.after(f.dispose);
  for (const id of ['first', 'second', 'third', 'fourth']) {
    f.sqlite.prepare('INSERT INTO occasions(id,slug,name_en,is_active,sort_order,created_at,updated_at) VALUES(?,?,?,1,1,1,1)').run(id, id, id);
    f.sqlite.prepare('INSERT INTO product_occasions(product_id,occasion_id,created_at) VALUES(?,?,1)').run(f.productId, id);
  }
  const criteria = {
    category: 'fictional-cups', occasion: ['first', 'second', 'third'],
    maxPrice: '100000', page: '3', sort: 'price-low', unknown: 'ignore-me',
  };
  const html = await shopHtml(f.db, 'cup', criteria);
  assert.ok(hasStorefrontContent('Shop', html));
  const quick = html.split('aria-label="Quick filters"')[1]?.split('</details>');
  const occasions = quick?.find(section => section.includes('value="fourth"') || section.includes('occasion=fourth'));
  assert.ok(occasions, 'All available occasions must remain selectable');
  assert.doesNotMatch(occasions, /href="[^"]*occasion=fourth/);
  assert.match(occasions, /<button(?=[^>]*type="submit")(?=[^>]*name="occasion")[^>]*value="fourth"/);
  assert.match(occasions, /<form[^>]*action="\/shop"[^>]*method="get"/);
  assert.doesNotMatch(occasions, /name="page"|ignore-me/);
  assert.doesNotMatch(occasions, /<a\s/);
  const readFields = (form: string) => new URLSearchParams(
    [...form.matchAll(/<input[^>]*type="hidden"[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)]
      .map(([, name, value]) => [name, value]),
  );
  const forms = [...occasions.matchAll(/<form\b[\s\S]*?<\/form>/g)].map(([form])=>form);
  assert.equal(forms.length, 4);
  assert.match(forms[0], /id="quick-add-occasion"/);
  assert.match(occasions, /<button[^>]*form="quick-add-occasion"[^>]*value="fourth"/);
  const current = readFields(forms[0]);
  assert.deepEqual(current.getAll('occasion'), criteria.occasion);
  assert.equal(current.get('category'), criteria.category);
  assert.equal(current.get('q'), 'cup');
  assert.equal(current.get('sort'), criteria.sort);
  assert.equal(current.get('maxPrice'), criteria.maxPrice);
  for (const [index, selection] of criteria.occasion.entries()) {
    const expected = new URLSearchParams(current);
    expected.delete('occasion', selection);
    assert.deepEqual([...readFields(forms[index + 1])], [...expected]);
  }
  const plain = await shopHtml(f.db, '', {category: criteria.category, occasion: ['first','second'], page:'7'});
  const adding = plain.match(/<form id="quick-add-occasion"[\s\S]*?<\/form>/)?.[0];
  assert.ok(adding);
  const fields = readFields(adding);
  fields.append('occasion', 'third');
  assert.equal(fields.toString(), 'page=1&category=fictional-cups&occasion=first&occasion=second&occasion=third');
});

void test('the brand filter shows the longest allowed label and rejects invalid labels in shared links and direct counts', async t => {
  const brand = 'A'.repeat(maxBrandLength);
  const f = await publishedOfferFixture({ brand });
  t.after(f.dispose);
  const html = await shopHtml(f.db, '', { brand });
  assert.ok(html.includes(brand + ' (1)'));
  assert.match(html, /Fictional new cup/);
  assert.equal(await countPublishedProducts(f.db, { brands: [brand] }), 1);
  for (const invalid of [brand + 'X', 'bad<name', 'bad\u0001name']) {
    assert.match(await shopHtml(f.db, '', { brand: invalid }), /Choose up to 100 brands from the list/);
    await assert.rejects(countPublishedProducts(f.db, { brands: [invalid] }), /Choose up to 100 brands from the list/);
  }
});

void test('a scheduled order pause stops dispatch suggestions and availability labels but leaves stock and browsing intact', async t => {
  const f = await publishedOfferFixture({ colours: true });
  t.after(f.dispose);
  const { db, sqlite, productId } = f;
  sqlite.prepare('UPDATE products SET made_to_order=0,preparation_days=0 WHERE id=?').run(productId);
  const { saveControl } = await import('../lib/control-centre/management');
  const { showControl } = await import('../lib/control-centre/access');
  const { StorefrontProductDetail } = await import('../components/catalog/storefront-product-detail');
  const { getPublishedProductBySlug } = await import('../lib/db/repositories/products');
  const { publicComparison } = await import('../lib/catalog/public-comparison');
  const now = Date.now(), starts = now + 120000;
  await saveControl(db, 'reviewer', {
    key: 'orders', revision: null, currentStart: null, starts,
    rule: { mode: 'paused', shops: [], checks: [] }, reason: 'Test the public dispatch filter',
  }, now);
  const query = 'indigo cup';
  const filters = { query, readyToDispatch: true };
  let clock = starts - 1;
  t.mock.method(Date, 'now', () => clock);
  const before = await readPublishedPage(db, filters);
  assert.equal(before.total, 1);
  assert.match(await shopHtml(db, query), /Ready to dispatch only/);
  assert.equal((await listHomepageLatestProducts(db))[0].purchasable, true);
  clock = starts;
  assert.equal(await countPublishedProducts(db, filters), 0);
  assert.equal((await readPublishedPage(db, filters)).total, 0);
  assert.deepEqual(await listPublishedSizes(db, filters), []);
  const [after] = await listPublishedProducts(db, { query });
  assert.equal(after.inventoryQuantity, before.products[0].inventoryQuantity);
  assert.equal(after.pricePaisa, before.products[0].pricePaisa);
  assert.equal((await listHomepageLatestProducts(db))[0].purchasable, false);
  const shop = await shopHtml(db, query);
  assert.match(shop, /Find a gift/);
  assert.match(shop, /New orders are paused/);
  assert.match(shop, /Fictional new cup/);
  assert.doesNotMatch(shop, /Ready to dispatch|name="ready"/);
  assert.match(await shopHtml(db, query, { ready: '1' }), /Clear the dispatch filter/);
  const comparison = await publicComparison(db, f.slug);
  assert.equal(comparison.status, 'ready');
  assert.equal(comparison.products[0].availability, 'New orders paused');
  assert.ok(comparison.products[0].options.every(item => !item.available));
  const product = await getPublishedProductBySlug(db, f.slug);
  assert.ok(product);
  const detail = renderToStaticMarkup(React.createElement(StorefrontProductDetail, {
    product, deliveryRates: null, initialChoice: { offer: 'medium' },
    newOrdersPaused: !await showControl(db, 'orders'),
  }));
  assert.equal(detail.match(/New orders paused/g)?.length, 2);
  assert.doesNotMatch(detail, /Available to order|available for this option|Ready to dispatch/);
});

void test('English search joins words in any order, handles plurals, and puts direct matches first', async () => {
  const f = await publishedOfferFixture({colours:true});
  try {
    for (const [id,title] of [['tea','Tea bowl'],['tray','Serving tray'],['bag','Wool bag'],['purse','Leather purse']]) {
      f.sqlite.prepare(`INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,
      inventory_quantity,producer,materials,status,created_at,updated_at,published_at)
      VALUES(?,'registered','cups',?,?,?,'Fictional accessory',20000,1,'Maker','Cotton','published',1,1,1)`).run(id,id,id,title);
    }
    for (const [query, direct] of [['bags', true], ['tote', false], ['bowll', false], ['bowl tea', true]] as const) {
      const results = await readPublishedPage(f.db, {query, sort:'relevance', limit:1});
      assert.equal(Boolean(results.products[0]?.hasDirectMatch), direct, query);
    }
    for(const [query,id] of [['bowls','tea'],['bowl tea','tea'],['bowll','tea'],['tray serving','tray'],['trays','tray'],
      ['purse','purse'],['bags','bag'],['tote','bag'],['woolen','bag'],['woollen bags','bag']]){
      const rows=await listPublishedProducts(f.db,{query,sort:'relevance'});
      assert.equal(rows[0]?.id,id,query);
      assert.equal((await readSearchSuggestions(f.db,query)).find(row=>row.kind==='product')?.href,'/products/'+id,query);
    }
  } finally { f.dispose(); }
});

void test('single-word search stops on the first matching term and binds new values on both databases', () => {
  for (const db of [{dialect:'mariadb'},{}] as unknown as D1Database[]) {
    const first=productSearch(db,'cup'), second=productSearch(db,'basket');
    for(const part of ['cte','join','predicate','titleRank','exact'] as const) {
      assert.equal(first[part],second[part]);
      assert.doesNotMatch(first[part],/COUNT\(DISTINCT|\bcup\b/i);
    }
    assert.notDeepEqual(first.cteBindings,second.cteBindings);
    assert.match(productSearch(db,'bowl tea').predicate,/COUNT\(DISTINCT/);
  }
});
