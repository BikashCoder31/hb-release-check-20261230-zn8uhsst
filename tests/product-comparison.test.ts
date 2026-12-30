import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registerHooks } from 'node:module';
import { GiftFinder } from '../components/catalog/gift-finder';
import assert from 'node:assert/strict';
import { publishedOfferFixture } from './helpers/public-offer-fixture';
import { saveControl } from '../lib/control-centre/management';
import {bestChoices} from '../lib/catalog/compare-choices';
import { comparisonItems, comparisonHref } from '../lib/catalog/comparison';
import { publicComparison } from '../lib/catalog/public-comparison';
import { saveShopHoliday } from '../lib/sellers/holiday-mode';
import { getPublishedProductBySlug } from '../lib/db/repositories/products';

void test('interactive choices wait for the browser while the plain gift search stays usable', async () => {
  const links = registerHooks({ resolve(specifier, context, next) {
    return specifier === 'next/link' ? { shortCircuit: true, url: "data:text/javascript,export default 'a'" } : next(specifier, context);
  } });
  const { HelpChoose } = await import('../components/catalog/help-choose').finally(() => links.deregister());
  const guide = renderToStaticMarkup(createElement(HelpChoose, { products: [] }));
  assert.match(guide, /<fieldset disabled/);
  assert.match(guide, /<input [^>]*disabled[^>]*inputMode="numeric"/i);
  const gift = renderToStaticMarkup(createElement(GiftFinder, { categories: [], occasions: [], today: '2026-12-29' }));
  const shortcuts = gift.match(/<button[^>]+type="button"[^>]*>/g);
  assert.ok(shortcuts?.length && shortcuts.every(button => button.includes('disabled')));
  const amount = gift.match(/<input [^>]*name="maxPrice"[^>]*>/);
  assert.ok(amount && !amount[0].includes('disabled'));
});

void test('comparison links contain one to three unique product slugs and reject extra or malformed values', () => {
  const slugs = ['blue-cup', 'red-scarf', 'green-tea'];
  assert.deepEqual(comparisonItems('blue-cup'), ['blue-cup']);
  assert.deepEqual(comparisonItems(slugs), slugs);
  assert.equal(comparisonHref(slugs), '/shop/compare?item=blue-cup&item=red-scarf&item=green-tea');
  for (const invalid of [null, 1, '', '?offer=private', '../shop', 'a'.repeat(192),
    ['cup','cup'], [...slugs, 'extra'], ['cup', {}]])
    assert.equal(comparisonItems(invalid), null);
});

void test('comparison follows current public prices, exact options, shop breaks and scheduled closure without writes', async t => {
  const f = await publishedOfferFixture();
  t.after(f.dispose);
  const listing = await getPublishedProductBySlug(f.db, f.slug);
  assert.ok(listing);
  const changes = () => f.sqlite.prepare('SELECT total_changes() AS total').get()!.total;
  const initial = changes();
  const result = await publicComparison(f.db, ['unknown-product', f.slug]);
  assert.equal(result.status, 'ready');
  assert.equal(result.missing, true);
  assert.equal(result.products.length, 1);
  const product = result.products[0];
  const medium=product.options.find(o=>o.id==='medium')!;
  const cheapest={...product,preparationDays:4,slug:'first',options:[{...medium,price:1,available:false,id:'sold-out'}, {...medium,price:12550}]};
  const quick={...product,preparationDays:0,price:22500,options:[],slug:'quick'};
  const list=[cheapest,quick,{...quick,orderable:false,slug:'unavailable',price:10}];
  assert.equal(bestChoices(list,'price','')![0].href,'/products/first?offer=medium');
  assert.deepEqual(bestChoices(list,'price','125'),[]);
  assert.equal(bestChoices(list,'time','126')![0].price,12550);
  assert.equal(bestChoices(list,'time','')![0].href,'/products/quick');
  assert.equal(bestChoices([...list,{...quick,slug:'also'}],'time','')!.length,2);
  assert.equal(bestChoices(list,'price','12.5'),null);
  assert.equal(product.price, listing.pricePaisa);
  assert.equal(product.origin, listing.originDisclosure);
  assert.equal(product.shop, listing.makerName);
  assert.equal(product.options.find(o => o.id === 'small')?.available, false);
  assert.equal(product.options.find(o => o.id === 'medium')?.price,
    listing.offerSet!.offers.find(o => o.id === 'medium')?.pricePaisa);
  assert.equal(product.options.find(o => o.id === 'medium')?.available, true);
  assert.doesNotMatch(JSON.stringify(result), /sellerSku|originEvidenceReference|licenceReference|unknown-product|PRIVATE/);
  assert.deepEqual(await publicComparison(f.db, [f.slug, f.slug]), { status: 'invalid' });
  assert.equal(changes(), initial);

  await saveShopHoliday(f.db, { userId: 'registered-owner', authSubject: 'registered-owner', sellerId: 'registered' },
    { paused: true, revision: null, sellerId: 'registered' });
  const away = await publicComparison(f.db, f.slug);
  assert.equal(away.status, 'ready');
  assert.equal(away.products[0].availability, 'Shop on a break');
  assert.ok(away.products[0].options.every(option => !option.available));
  const now = Date.now(), starts = now + 100000;
  await saveControl(f.db, 'reviewer', { key:'productCompare', revision:null, currentStart:null, starts,
    rule:{mode:'off',shops:[],checks:[]}, reason:'Scheduled test of direct links' }, now);
  assert.equal((await publicComparison(f.db, f.slug)).status, 'ready');
  t.mock.method(Date, 'now', () => starts);
  assert.deepEqual(await publicComparison(f.db, f.slug), { status:'disabled' });
});
