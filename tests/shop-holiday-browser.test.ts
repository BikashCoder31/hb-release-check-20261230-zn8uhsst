import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import './helpers/public-checkout-runtime';
import { publicCheckoutFixture } from './helpers/public-checkout-fixture';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { holidayEditor } from '../lib/sellers/holiday-mode';
import { getCart } from '../lib/db/repositories/cart';
import { publicComparison } from '../lib/catalog/public-comparison';
import { showControl } from '../lib/control-centre/access';

// All requests are intercepted. These are the actual editors backed by one
// in-memory fixture per viewport. No launcher, shared shop or payment provider.
void test('Super Admin, seller and buyer manage breaks and compare listings on a phone and a desktop', { timeout: 120000 }, async () => {
  const bundle = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ControlCentre} from './components/admin/control-centre';
      import {ShopHoliday} from './components/seller/shop-holiday';
      import {ComparePicker, ComparisonSummary} from './components/catalog/compare-picker';
      import {ComparisonTable} from './components/catalog/comparison-table';
      const data = window.fixtureData;
      createRoot(document.querySelector('main')).render(location.pathname==='/shop' ?
        data.enabled ? <><ComparisonSummary/>{data.items.map(item=><ComparePicker key={item.slug} {...item}/>)}</> : <p>Shop</p> :
        location.pathname==='/shop/compare' ? data.status==='ready' ? <ComparisonTable {...data}/> : <p>Comparisons are paused</p> :
        location.pathname.startsWith('/seller')
        ? <ShopHoliday {...data}/> : <ControlCentre {...data}/>);
    ` },
    bundle: true, write: false, platform: 'browser', format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'fixture', setup(builder) { stubFixtureLink(builder); stubFixtureImage(builder); } }],
  });
  const css = (await postcss([tailwind()]).process(
    (await readFile('app/globals.css','utf8')).replace("@import 'tailwindcss';",
      "@import 'tailwindcss' source(none);\n@source '../components';"), { from: 'app/globals.css' })).css;
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright') as typeof import('playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
  const { PATCH } = await import('../app/api/seller/holiday/route');
  const owner = { sellerId: 'registered', userId: 'registered-owner', authSubject: 'registered-owner' };
  const origin = 'https://public-checkout.test';
  try {
    for (const width of [360, 1366]) {
      const f = await publicCheckoutFixture();
      const page = await browser.newPage({ viewport: { width, height: 840 }, serviceWorkers: 'block' });
      try {
        const items = [{ slug: f.slug, name: 'Original cup' }];
        for (const slug of ['red-cup','tall-cup','small-cup']) {
          f.sqlite.prepare(`INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,inventory_quantity,
            producer,country_of_origin,materials,status,created_at,updated_at)
            SELECT ?,seller_id,category_id,?,?,?,'A fictional cup',12550,8,'Fictional maker','NP','Clay','published',
            created_at,updated_at FROM products WHERE id=?`).run(slug, slug, 'FIX-' + slug, slug, f.productId);
          items.push({ slug, name: slug });
        }
        globalThis.publicCheckoutDb = f.db;
        globalThis.publicCheckoutActor = { ...owner, email: 'registered-owner@local.hastabazaar.test' };
        page.setDefaultTimeout(10000);
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', async route => {
          const req = route.request(), url = new URL(req.url());
          if (url.origin !== origin) return route.abort();
          try {
            if (req.isNavigationRequest()) {
              const data = url.pathname === '/shop' ? { enabled: await showControl(f.db, 'productCompare'), items }
                : url.pathname === '/shop/compare' ? await publicComparison(f.db, url.searchParams.getAll('item'))
                : url.pathname.startsWith('/seller')
                ? { sellerId: owner.sellerId, actorId: owner.userId, ...await holidayEditor(f.db, owner) }
                : { actor: 'reviewer', initial: await controlPanel(f.db) };
              return route.fulfill({ contentType: 'text/html', body: `<!DOCTYPE html>
                <meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css">
                <main style="max-width:980px;margin:auto;padding:16px"></main>
                <script>window.fixtureData=${JSON.stringify(data)}</script><script type="module" src="/entry.js"></script>` });
            }
            if (url.pathname === '/styles.css') return route.fulfill({ contentType: 'text/css', body: css });
            if (url.pathname === '/entry.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
            if (url.pathname === '/api/admin/control-centre') {
              assert.equal(req.headers()['x-hastabazaar-actor'], 'reviewer');
              await saveControl(f.db, 'reviewer', req.postDataJSON());
              return route.fulfill({ json: await controlPanel(f.db) });
            }
            if (url.pathname === '/api/seller/holiday') {
              const response = await PATCH(new Request(req.url(), { method: req.method(), headers: req.headers(), body: req.postData() }));
              return route.fulfill({ status: response.status, json: await response.json() });
            }
            return route.fulfill({ status: 204 });
          } catch (e) {
            errors.push(String(e));
            return route.fulfill({ status: 500 });
          }
        });
        const button = (name: string) => page.getByRole('button', { name, exact: true });
        const fits = async () => assert.ok(await page.evaluate(() =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll('dialog')].every(el => el.scrollWidth <= el.clientWidth + 1)));
        await page.goto(origin + '/seller/profile');
        await button('Pause new orders').click();
        await fits();
        await button('Cancel').click();
        assert.equal((await getCart(f.db, f.cartHash)).hasUnavailableItems, false);
        await button('Pause new orders').click();
        await button('Yes, pause orders').click();
        await button('End my break').waitFor();
        assert.equal((await getCart(f.db, f.cartHash)).hasUnavailableItems, true);
        await page.goto(origin + '/admin/control-centre');
        await button('Manage Shop holiday mode').click();
        await page.getByLabel('Availability').selectOption('off');
        await page.getByLabel('Reason for change').fill('Test stopping new breaks');
        await button('Preview change').click();
        await fits();
        await button('Confirm change').click();
        await page.getByText('Shop holiday mode saved.', { exact: false }).waitFor();
        await page.goto(origin + '/seller/profile');
        await button('End my break').click();
        await button('Yes, end my break').click();
        await button('Pause new orders').waitFor();
        assert.equal(await button('Pause new orders').isDisabled(), true);
        assert.equal((await getCart(f.db, f.cartHash)).hasUnavailableItems, false);
        await fits();
        await page.goto(origin + '/shop');
        for (const item of items.slice(0, 3)) await button('Compare ' + item.name).click();
        await page.getByText('Review 3 picks to swap').waitFor();
        await page.getByRole('link', { name:'Compare products', exact:true }).click();
        await button('Copy link').waitFor();
        const shared = page.url();
        assert.deepEqual(new URL(shared).searchParams.getAll('item'), items.slice(0, 3).map(item => item.slug));
        assert.equal(await page.getByRole('columnheader').count(), 3);
        await page.getByText('Help me choose',{exact:true}).click();
        await page.getByLabel('Item budget in rupees').fill('1');
        await page.getByText(/No available choice fits/).waitFor();
        await page.getByLabel('Item budget in rupees').fill('1500');
        await page.getByLabel('Ready to send soonest').check();
        await page.getByText(/Time to send does not include/).waitFor();
        await fits();
        await page.getByText('Help me choose',{exact:true}).click();
        await page.getByText('3 options', { exact: true }).click();
        await page.getByText('Medium', { exact: true }).waitFor();
        await fits();
        await page.getByRole('link', { name: 'Remove red-cup' }).click();
        await page.getByRole('link', { name: 'Choose another product' }).click();
        await page.getByText('2 of 3 chosen').waitFor();
        await page.goto(origin + '/admin/control-centre');
        await button('Manage Help me choose').click();
        await page.getByLabel('Availability').selectOption('off');
        await page.getByLabel('Reason for change').fill('Pause suggested choices');
        await button('Preview change').click();
        await button('Confirm change').click();
        await page.getByText('Help me choose saved.', { exact: false }).waitFor();
        await page.goto(shared);
        await page.getByRole('table').waitFor();
        assert.equal(await page.getByText('Help me choose',{exact:true}).count(),0);
        await page.goto(origin + '/admin/control-centre');
        await button('Manage Compare products').click();
        await page.getByLabel('Availability').selectOption('off');
        await page.getByLabel('Reason for change').fill('Close shared comparison links');
        await button('Preview change').click();
        await button('Confirm change').click();
        await page.getByText('Compare products saved.', { exact: false }).waitFor();
        await page.goto(shared);
        await page.getByText('Comparisons are paused').waitFor();
        assert.equal(await page.getByRole('table').count(), 0);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
        globalThis.publicCheckoutActor = null;
        f.dispose();
      }
    }
  } finally { await browser.close(); }
});
