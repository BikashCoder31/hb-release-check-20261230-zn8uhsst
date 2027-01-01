import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import {
  stubFixtureImage,
  stubFixtureLink,
} from './helpers/browser-fixture-link';

void test('public prices use the chosen offer and show savings only for a higher verified price', async (t) => {
  const sample = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { StorefrontProductDetail } from './components/catalog/storefront-product-detail';
        import { HomepageProductCard } from './components/homepage/homepage-products';
        import homepage from './components/homepage/homepage.module.css';
        import { ProductCard } from './components/catalog/product-card';
        import { SavedProductGrid } from './components/account/saved-product-grid';
        import { CartOfferSavings } from './components/commerce/cart-offer-savings';
        import { summarizePublicOffers } from './lib/products/offer-price-display';

        const options = new URLSearchParams(location.search);
        const varied = options.has('options') || options.has('differentOriginals');
        const values = [{id:'pink',label:'Pink'}, {id:'blue',label:'Blue'}];
        const fixed = {id:'flower',versionId:'v1',selection:[],pricePaisa:options.has('partial') ? 76550 : 31500,
          compareAtPricePaisa:options.has('sale') ? 50000 : options.has('partial') ? 100000 :
            options.has('lower') ? 30000 : options.has('equal') ? 31500 : null,orderable:true,available:20,
          availability:'available',unitsPerOffer:1,baseUnit:'piece',mediaId:'flower'};
        const offers = varied ? values.map(({id,label},i)=>({...fixed,id,
          pricePaisa:i && options.has('options') ? 39000 : 31500,compareAtPricePaisa:i ? null : 50000,
          selection:[{axisId:'colour',name:'Colour',valueId:id,value:label}]})) : [fixed];
        const display=summarizePublicOffers(offers);
        const product={id:'sample',nameEn:'Crochet flower key ring',pricePaisa:display.pricePaisa,
          compareAtPricePaisa:display.compareAtPricePaisa,priceFrom:display.from,preparationDays:2,
          media:[{id:'flower',altEn:'Pink flower key ring'}],inventoryQuantity:20,purchasable:true,
          sellerId:'seller',tradingName:'Sample Crafts',originDisclosure:'Bhaktapur, Nepal',descriptionEn:'One handmade flower key ring.',
          offerSet:{productId:'sample',versionId:'v1',details:{},orderable:true,display,offers,
            axes:varied?[{id:'colour',label:'Colour',values}]:[]}};
        const card={...product,name:product.nameEn,image:'/flower.svg',imageAlt:product.nameEn,
          slug:'sample',category:'Gift',price:'315'};
        const normal={...card,slug:'other',name:'Crochet flower charm',compareAtPricePaisa:null};
        const savedItem=options.has('legacy') ? {...card,offerSet:null} :
          options.has('oldpair') ? {...card,pricePaisa:30000,compareAtPricePaisa:60000} : card;
        const line={offerId:fixed.id,offerVersionId:fixed.versionId,publicVersionId:'published',
          pricePaisa:fixed.pricePaisa,quantity:2,inventoryQuantity:20,productStatus:'published',
          selectedOffer:fixed,currentChoice:{...fixed,publicVersionId:'published'}};
        createRoot(document.querySelector('main')).render(<>
          <StorefrontProductDetail product={product} deliveryRates={null}/>
          <section aria-label="More products" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <ProductCard product={card}/><ProductCard product={normal}/>
          </section>
          <section aria-label="Homepage" className={homepage.page+' '+homepage.arrivals}>
            <HomepageProductCard product={card}/>
            <HomepageProductCard product={{...normal,originDisclosure:'Not yet confirmed'}}/>
          </section>
          <section aria-label="Saved products"><SavedProductGrid items={[savedItem]}/></section>
          {!varied && <section aria-label="Cart savings">
            <CartOfferSavings item={line}/>
            <CartOfferSavings item={{...line,publicVersionId:'stale'}}/>
          </section>}
        </>);
      `,
    },
    outfile: 'storefront.js',
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'isolated-framework',
        setup(builder) {
          stubFixtureImage(builder);
          stubFixtureLink(builder);
          builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
          builder.onLoad({ filter: /^navigation$/, namespace: 'fixture' }, () => ({
            contents: 'export function useRouter(){return{refresh(){}}}',
          }));
        },
      },
    ],
  });
  const styles = await postcss([tailwind()]).process(
    (await readFile('app/globals.css', 'utf8')).replace(
      "@import 'tailwindcss';",
      "@import 'tailwindcss' source(none);\n@source '../components';\n@source '../app/products';",
    ),
    { from: 'app/globals.css' },
  );
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const request = route.request();
    if (request.resourceType() === 'document')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body class="min-h-screen bg-[#f5efe3] text-[#14213d]"><main class="mx-auto w-[calc(100%-2rem)] max-w-[1264px] py-4 md:w-[calc(100%-6rem)]"></main></body>',
      });
    if (request.resourceType() === 'image')
      return route.fulfill({
        contentType: 'image/svg+xml',
        body:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><rect width="240" height="240" fill="#fffaf3"/><circle cx="120" cy="56" r="31" stroke="#9c8056" stroke-width="6" fill="none"/><path d="M120 86v48" stroke="#9c8056" stroke-width="6"/><g fill="#e59d99">' +
          Array.from(
            { length: 6 },
            (_, i) =>
              '<ellipse cx="120" cy="112" rx="24" ry="33" transform="rotate(' +
              i * 60 +
              ' 120 145)"/>',
          ).join('') +
          '</g><circle cx="120" cy="145" r="27" fill="#f3c871"/></svg>',
      });
    if (request.resourceType() === 'fetch') errors.push(request.url());
    return route.abort();
  });
  async function visit(mode: string) {
    await page.goto('https://sample.test/products/keyring?' + mode);
    await page.addStyleTag({ content: styles.css });
    await page.addStyleTag({ content: sample.outputFiles.find(file=>file.path.endsWith('.css'))!.text });
    await page.addScriptTag({ content: sample.outputFiles.find(file=>file.path.endsWith('.js'))!.text });
    await page.locator('[data-public-offer-price]').waitFor();
  }
  const price = page.getByLabel('Product options and price');
  const more = page.getByRole('region', { name: 'More products' });
  const cards = more.getByRole('link');
  const home = page.getByRole('region',{ name: 'Homepage' }).getByRole('article');
  const saved = page.getByRole('region', { name: 'Saved products' });
  const cart = page.getByRole('region', { name: 'Cart savings' });
  const outputs = process.env.HB_BUYER_PRICE_PICTURES;
  if (outputs)
    for (const mode of ['sale', 'single']) {
      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 880 });
        await visit(mode);
        await page.evaluate(() =>
          Promise.all(Array.from(document.images, (img) => {
            // Full-page test pictures include cards below the lazy-load threshold.
            img.loading = 'eager';
            return img.decode();
          })),
        );
        await page.screenshot({
          path: outputs + '-' + mode + '-' + width + '.png',
          animations: 'disabled',
        });
        await home.first().screenshot({
          path: outputs + '-home-' + mode + '-' + width + '.png',
          animations: 'disabled',
        });
        await more.screenshot({
          path: outputs + '-cards-' + mode + '-' + width + '.png',
          animations: 'disabled',
        });
      }
    }
  for (const mode of ['single', 'lower', 'equal', 'differentOriginals']) {
    await visit(mode);
    assert.match(await price.innerText(), /NPR 315/);
    assert.doesNotMatch(
      await page.locator('main').innerText(),
      /From NPR|% off|save NPR/i,
    );
    assert.equal(await page.locator('del').count(), 0);
  }
  await visit('legacy&sale');
  assert.match(await saved.innerText(),/37% OFF/);
  await visit('oldpair&sale');
  assert.doesNotMatch(await saved.innerText(),/NPR 500|NPR 600|OFF|You save/);
  await visit('partial');
  assert.match(
    (await price.innerText()).replace(/\s+/g, ' '),
    /NPR 765\.50\s*NPR 1,000\s*23\.5% OFF\s*You save NPR 234\.50\./,
  );
  await visit('sale');
  assert.match(await home.first().innerText(),/On sale/i);
  assert.doesNotMatch(await home.last().innerText(),/On sale|origin|not yet confirmed|% off/i);
  for (const card of [home.first(), cards.first(), saved]) {
    assert.match(await card.innerText(),/Origin · Bhaktapur, Nepal/);
    assert.doesNotMatch(await card.innerText(),/seller[ -]declared/i);
  }
  for (const area of [price, home.first(), cards.first(), saved]) {
    assert.match(
      (await area.innerText()).replace(/\s+/g, ' '),
      /NPR 315\s*NPR 500\s*37% OFF\s*You save NPR 185\./,
    );
    assert.equal(await area.locator('del').innerText(), 'NPR 500');
  }
  assert.match((await cart.innerText()).replace(/\s+/g, ' '), /NPR 1,000\s*37% off\s*Save NPR 370/);
  assert.equal(await cart.getByText('37% off', { exact: true }).count(), 1);
  assert.doesNotMatch(
    await cards.last().innerText(),
    /NPR 500|% off|save NPR/i,
  );
  for (const width of [320, 390, 820, 1440]) {
    await page.setViewportSize({ width, height: 880 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.equal(await home.first().evaluate(el=>el.scrollWidth <= el.clientWidth), true);
    assert.equal(await home.first().locator('del').isVisible(),true);
    if (width < 1024)
      assert.match(
        await page.locator('h1').first().locator('..').innerText(),
        /You save NPR 185\./,
      );
  }
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 880 });
    await visit('options');
    assert.match(await price.innerText(), /From NPR 315/);
    assert.doesNotMatch(await price.innerText(), /37%|save NPR/i);
    await page.getByRole('button', { name: 'Pink' }).click();
    await price.getByText('37% OFF').waitFor();
    if (width < 1024)
      assert.match(
        await page.locator('h1').first().locator('..').innerText(),
        /You save NPR 185\./,
      );
    await page.getByRole('button', { name: 'Blue' }).click();
    await price.getByText('NPR 390', { exact: true }).waitFor();
    await visit('options');
    await price.getByText('NPR 390', { exact: true }).waitFor();
    assert.doesNotMatch(
      await page.locator('main').innerText(),
      /NPR 500|% off|save NPR/i,
    );
    await page.getByRole('button', { name: 'Clear choices' }).click();
    await price.getByText('From NPR 315', { exact: true }).waitFor();
  }
  assert.deepEqual(errors, []);
});
