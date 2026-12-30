import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import {
  origin,
  owner,
  shopFixture,
  state,
} from './helpers/shop-confidence-fixture';
import {
  stubFixtureImage,
  stubFixtureLink,
} from './helpers/browser-fixture-link';
import { controlPanel } from '../lib/control-centre/management';
import { showControl } from '../lib/control-centre/access';
import { savedCollections } from '../lib/account/collections';
import {
  getPublicMakerProfile,
  listPublishedProductsByMaker,
} from '../lib/db/repositories/customers';
import { saveTaxonomy } from '../lib/db/repositories/catalog-admin';
import { shopActivity } from '../lib/sellers/shop-activity';
import { shopReportQueue } from '../lib/sellers/shop-reports';

void test('customer lists, reports, shop stories, photo zoom and seller activity follow Super Admin changes on mobile and desktop', async (t) => {
  const settings = await import('../app/api/admin/control-centre/route');
  const report = await import('../app/api/account/shop-reports/route');
  const review = await import('../app/api/admin/cases/shop-reports/route');
  const list = await import('../app/api/account/collections/route');
  const media = await import('../app/api/product-media/[id]/route');
  const style = await postcss([tailwind()]).process(
    (await readFile('app/globals.css', 'utf8')).replace(
      "@import 'tailwindcss';",
      "@import 'tailwindcss' source(none);\n@source '../components';\n@source '../app/makers';\n@source '../app/account/wishlist';",
    ),
    { from: 'app/globals.css' },
  );
  // Keep the page markup, actions, settings, database reads and API handlers.
  // Supply server results to these two pages without starting a local server.
  const mocks: Record<string, string> = {
    'cloudflare:workers': 'export const env={}',
    'next/navigation':
      'export function useRouter(){return {refresh(){location.reload()}}};export function notFound(){throw Error("Missing shop")}',
    '@/components/layout/site-header': 'export const SiteHeader=()=>null;',
    '@/components/layout/site-footer': 'export const SiteFooter=()=>null;',
    '@/lib/auth/customer':
      'export async function requireCustomerPage(){return {userId:"customer"}}',
    '@/lib/db/d1': 'export const requireDatabase=()=>({})',
    '@/lib/db/repositories/customers':
      'export const getPublicMakerProfile=()=>window.data.maker,listPublishedProductsByMaker=()=>window.data.products,listWishlist=()=>window.data.items',
    '@/lib/control-centre/access':
      'export const showControl=(_,key)=>window.data.controls[key]',
    '@/lib/sellers/public-profile-media':
      'export const getReviewedPublicProfileExtras=()=>null',
    '@/lib/sellers/holiday-mode':
      'export const readShopHolidays=()=>({paused:false}),holidayMessage=""',
    '@/lib/account/collections':
      'export const savedCollections=()=>({...window.data,groups:new Map(window.data.groups),revisions:new Map(window.data.revisions)})',
  };
  const bundle = await build({
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'fixture',
        setup(builder) {
          stubFixtureLink(builder);
          stubFixtureImage(builder);
          builder.onResolve({ filter: /.*/ }, (args) =>
            mocks[args.path]
              ? { path: args.path, namespace: 'fixture-shop' }
              : undefined,
          );
          builder.onLoad(
            { filter: /.*/, namespace: 'fixture-shop' },
            (args) => ({
              contents: mocks[args.path],
              loader: 'tsx',
              resolveDir: process.cwd(),
            }),
          );
        },
      },
    ],
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ControlCentre} from './components/admin/control-centre';
      import {ProductGallery} from './components/catalog/product-gallery';
      import {ShopReports} from './components/admin/shop-reports';
      import {ShopActivity} from './components/seller/shop-activity';
      import Wishlist from './app/account/wishlist/page';
      import Shop from './app/makers/[id]/page';
      async function display(){
        const path=location.pathname,data=window.data;
        if(path==='/admin')return <ControlCentre actor="reviewer" initial={data.panel} initialUpdate={12}/>;
        if(path==='/admin/cases')return <ShopReports actor="reviewer" queue={data.queue}/>;
        if(path==='/seller')return <><h1>Sales</h1><ShopActivity activity={data.activity}/></>;
        if(path==='/account/wishlist')return Wishlist();
        if(path==='/product')return <ProductGallery media={data.media} productName="Cup" zoom={data.zoom}/>;
        return Shop({params:{id:'registered'},searchParams:Object.fromEntries(new URLSearchParams(location.search))});
      }
      display().then(page=>createRoot(document.querySelector('#root')).render(page));`,
    },
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
  });
  t.after(() => browser.close());
  for (const width of [320, 1366]) {
    const f = await shopFixture();
    const { db } = f;
    await f.activity(Date.now() - 10000);
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      offline: true,
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    async function props(url: URL) {
      const path = url.pathname;
      if (path === '/admin') return { panel: await controlPanel(db) };
      if (path === '/admin/cases')
        return {
          queue: await shopReportQueue(
            db,
            'reviewer',
            url.searchParams.get('view') === 'shop-history',
          ),
        };
      if (path === '/seller')
        return { activity: await shopActivity(db, owner) };
      if (path === '/account/wishlist') {
        const items = await f.wishlist();
        const { groups, revisions, ...rest } = await savedCollections(
          db,
          'customer',
          items,
        );
        return {
          items,
          ...rest,
          groups: [...groups],
          revisions: [...revisions],
        };
      }
      if (path === '/product') {
        const rows = f.sqlite
          .prepare(
            'SELECT id,alt_en AS altEn FROM product_media WHERE product_id=? ORDER BY id',
          )
          .all(f.productId);
        return {
          media: rows,
          zoom: await showControl(db, 'mediaZoom', 'registered'),
        };
      }
      const controls: Record<string, boolean> = {};
      for (const key of [
        'shopStories',
        'mediaZoom',
        'shopReports',
        'orders',
        'shopSearch',
      ] as const)
        controls[key] = await showControl(db, key, 'registered');
      return {
        controls,
        products: await listPublishedProductsByMaker(db, 'registered'),
        maker: {
          ...(await getPublicMakerProfile(db, 'registered')),
          tradingName: 'Fictional Shop',
          businessDescription: 'Made in our family workshop.',
        },
      };
    }
    await page.route('**/*', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      try {
        if (url.origin !== origin) return route.abort();
        if (req.isNavigationRequest())
          return route.fulfill({
            contentType: 'text/html',
            body:
              '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
              style.css +
              '</style><div id="root" class="p-3"></div><script>window.data=' +
              JSON.stringify(await props(url)) +
              '</script><script src="/test.js"></script>',
          });
        if (url.pathname === '/test.js')
          return route.fulfill({
            contentType: 'text/javascript',
            body: bundle.outputFiles[0].text,
          });
        if (!url.pathname.startsWith('/api/')) return route.abort();
        const input = new Request(url, {
          method: req.method(),
          headers: req.headers(),
          body: req.postData() ?? undefined,
        });
        state.actor = url.pathname.startsWith('/api/admin/')
          ? 'reviewer'
          : 'customer';
        if (url.pathname.startsWith('/api/product-media/')) {
          const id = url.pathname.split('/').at(-1)!;
          const response = await media.GET(input, {
            params: Promise.resolve({ id }),
          });
          return route.fulfill({
            status: response.status,
            contentType: 'image/png',
            body: Buffer.from(await response.arrayBuffer()),
          });
        }
        const response =
          url.pathname === '/api/admin/control-centre'
            ? await settings.POST(input)
            : url.pathname === '/api/admin/cases/shop-reports'
              ? await review.POST(input)
              : url.pathname === '/api/account/collections'
                ? await list.POST(input)
                : req.method() === 'GET'
                  ? await report.GET(input)
                  : await report.POST(input);
        if (!response.ok)
          errors.push(
            url.pathname +
              ' ' +
              response.status +
              ' ' +
              (await response.clone().text()),
          );
        return route.fulfill({
          status: response.status,
          contentType: 'application/json',
          body: await response.text(),
        });
      } catch (error) {
        errors.push(String(error));
        return route.fulfill({ status: 500 });
      }
    });
    const fit = async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        page.url(),
      );
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true });
    async function pause(name: string) {
      await page.goto(origin + '/admin');
      await button('Manage ' + name).click();
      await page.getByLabel('Availability').selectOption('paused');
      await page
        .getByLabel('Reason for change')
        .fill('Check this setting in the fictional shop.');
      await button('Preview change').click();
      await fit();
      await button('Confirm change').click();
      await page.getByText(name + ' saved.', { exact: false }).waitFor();
    }
    try {
      await saveTaxonomy(db, {
        kind: 'category', id: 'cups', actorId: 'reviewer', requestId: 'translate-cups', now: Date.now(),
        input: { slug: 'fictional-cups', nameEn: 'Tea cups', nameNe: 'चियाका कप', isActive: true, sortOrder: 0 },
      });
      await page.goto(origin + '/makers/registered');
      await page.getByText('Made in our family workshop.').waitFor();
      await page.locator('input[name=find]').fill('चियाका');
      await button('Find items').click();
      await page.getByText('1 matching item', { exact: true }).waitFor();
      await fit();
      assert.ok(
        await page.evaluate(
          () =>
            document.querySelector('#maker-products')!.getBoundingClientRect()
              .y <
            document.querySelector('#maker-story')!.getBoundingClientRect().y,
        ),
      );
      await button('Report this shop').click();
      await page.getByLabel('An item may be unsafe').check();
      await fit();
      await button('Send report').click();
      await page.getByText(/Our team has this report/).waitFor();
      await pause('Report a shop');
      await pause('Meet the maker');
      await page.goto(origin + '/makers/registered');
      await page.getByText('Shop products', { exact: true }).waitFor();
      assert.equal(await button('Report this shop').count(), 0);
      assert.equal(await page.locator('#maker-story').count(), 0);
      await page.goto(origin + '/admin/cases?view=shop-reports');
      await page.getByLabel('I checked and found no issue').check();
      await fit();
      await button('Close report').click();
      await page.getByText(/Report closed/).waitFor();
      await page.getByRole('link', { name: 'See history' }).click();
      await page.getByText(/I checked and found no issue/).waitFor();
      await page.goto(origin + '/account/wishlist');
      await page.getByText('Add to collection', { exact: true }).click();
      await page.getByLabel('New collection name').fill('उपहार');
      await fit();
      await button('Add item').click();
      await page.getByRole('heading', { name: /उपहार/ }).waitFor();
      await pause('Organise saved items');
      await page.goto(origin + '/account/wishlist');
      await page.getByText(/Adding to collections is paused/).waitFor();
      await page.getByText('Edit collection', { exact: true }).click();
      await button('Remove from collection').click();
      await page
        .getByRole('heading', { name: /उपहार/ })
        .waitFor({ state: 'hidden' });
      await page.goto(origin + '/product');
      await page.getByRole('button', { name: /Show photo 2/ }).click();
      await button('Zoom').click();
      await button('Zoom in').click();
      await page.getByText('200%').waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLImageElement>('dialog img')
            ?.naturalWidth === 4,
      );
      await fit();
      const photo = page.getByRole('region', { name: 'Photo' });
      await page.waitForFunction(
        () => document.querySelector('dialog section')!.scrollLeft > 0,
      );
      const initial = await photo.evaluate((element) => element.scrollLeft);
      await page.keyboard.press('ArrowLeft');
      assert.ok(
        (await photo.evaluate((element) => element.scrollLeft)) < initial,
      );
      await page.keyboard.press('Escape');
      assert.ok(
        await button('Zoom').evaluate(
          (element) => document.activeElement === element,
        ),
      );
      await pause('Zoom in on photos');
      await page.goto(origin + '/product');
      await page.getByText(/Photo 1 of/).waitFor();
      assert.equal(await button('Zoom').count(), 0);
      await page.goto(origin + '/seller');
      await page.getByRole('heading', { name: 'Shop activity' }).waitFor();
      assert.equal(await page.getByText('5 views · 5 visits').count(), 2);
      await fit();
      await pause('Shop activity');
      await page.goto(origin + '/seller');
      await page.getByRole('heading', { name: 'Sales' }).waitFor();
      assert.equal(
        await page.getByRole('heading', { name: 'Shop activity' }).count(),
        0,
      );
      assert.deepEqual(errors, []);
    } catch (error) {
      throw new Error(
        String(error) +
          ' ' +
          JSON.stringify(errors) +
          ' ' +
          (await page.locator('body').innerText()).slice(-600),
      );
    } finally {
      await page.close();
      f.dispose();
    }
  }
});
