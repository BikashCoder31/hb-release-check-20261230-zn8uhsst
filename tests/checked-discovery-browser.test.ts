import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { chromium } from 'playwright';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { checkedDiscoveryFixture } from './helpers/checked-discovery-fixture';
import {
  stubFixtureImage,
  stubFixtureLink,
} from './helpers/browser-fixture-link';

// Render the real server page, then mount its interactive islands with the
// exact props returned by the page. All network requests stay in the fixture.
const runtime = {
  React,
  DB: undefined as D1Database | undefined,
  gift: null as unknown,
  sheet: null as unknown,
  search: null as unknown,
};
Object.assign(globalThis, { discoveryRuntime: runtime });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css'))
      return {
        url: 'data:text/javascript,export default {}',
        shortCircuit: true,
      };
    const stubs: Record<string, string> = {
      '@/lib/auth/customer':
        'export async function getCustomerReadContext(){return {customer:null,authenticated:false}}',
      '@/app/auth':
        'export function signInPath(path){return "/sign-in?returnTo="+encodeURIComponent(path)}',
      'next/navigation':
        'export function useRouter(){return {refresh(){}}} export function usePathname(){return "/products"} export function useSearchParams(){return new URLSearchParams()} export function notFound(){throw Error("Missing product")}',
      'cloudflare:workers': 'export const env=globalThis.discoveryRuntime',
      '@/lib/auth/staff':
        'export class StaffAuthorizationError extends Error{};export async function requireStaffApi(){return {id:"registered-owner",role:"super_admin"}}',
      'next/link':
        'export default function Link({prefetch,...props}){return globalThis.discoveryRuntime.React.createElement("a",props)}',
      'next/image':
        'export default function Image({fill,unoptimized,priority,...props}){return globalThis.discoveryRuntime.React.createElement("img",props)}',
      '@/components/layout/site-header':
        'export function SiteHeader(){return null}',
      '@/components/layout/site-footer':
        'export function SiteFooter(){return null}',
      '@/components/homepage/homepage-banner':
        'export function HomepageBanner(){return null}',
      '@/components/catalog/search-suggestion-field':
        'export function SearchSuggestionField(props){const r=globalThis.discoveryRuntime;r.search=props;return r.React.createElement("div",{id:"suggest",className:"min-w-0 flex-1"})}',
      '@/components/catalog/gift-finder':
        'export function GiftFinder(props){const r=globalThis.discoveryRuntime;r.gift=props;return r.React.createElement("div",{id:"gift"})}',
      '@/components/catalog/mobile-catalog-filters':
        'export function MobileCatalogFilters({children,...props}){const r=globalThis.discoveryRuntime;r.sheet={props,filter:children.props};return r.React.createElement("div",{id:"filters"})}',
    };
    return stubs[specifier]
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(stubs[specifier]),
          shortCircuit: true,
        }
      : next(specifier, context);
  },
});

void test(
  'Super Admin checks facts and edits gift advice, filter labels, order and product suggestions at both widths',
  { timeout: 130000 },
  async (t) => {
    const { default: Shop } = await import('../app/shop/page');
    const { default: Product } = await import('../app/products/[slug]/page');
    const suggestions = await import('../app/api/search/suggestions/route');
    const publication =
      await import('../app/api/admin/product-publications/route');
    const bundle = await build({
      stdin: {
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ControlCentre } from './components/admin/control-centre';
      import { ProductPublicationReview } from './components/admin/product-publication-review';
      import { SearchSuggestionField } from './components/catalog/search-suggestion-field';
      import { GiftFinder } from './components/catalog/gift-finder';
      import { CatalogueFilters } from './components/catalog/catalog-filters';
      import { MobileCatalogFilters } from './components/catalog/mobile-catalog-filters';
      const data=window.data;
      if (location.pathname.startsWith('/products/')) {
        // Product suggestions are server rendered.
      } else if (location.pathname==='/shop') {
        if(data.search) createRoot(document.getElementById('suggest')).render(<SearchSuggestionField {...data.search}/>);
        if(data.gift) createRoot(document.getElementById('gift')).render(<GiftFinder {...data.gift}/>);
        if(data.sheet) createRoot(document.getElementById('filters')).render(
          <MobileCatalogFilters {...data.sheet.props}><CatalogueFilters {...data.sheet.filter}/></MobileCatalogFilters>);
      } else createRoot(document.querySelector('main')).render(location.pathname==='/admin/control-centre'
        ? <ControlCentre actor="registered-owner" initial={data.initial} />
        : <ProductPublicationReview caseId={data.caseId} actorId="registered-owner" />);
    `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'discovery-fixture',
          setup(builder) {
            stubFixtureImage(builder);
            stubFixtureLink(builder);
            builder.onResolve({ filter: /^next\/navigation$/ }, () => ({
              path: 'nav',
              namespace: 'discovery',
            }));
            builder.onLoad({ filter: /.*/, namespace: 'discovery' }, () => ({
              contents: 'export function useRouter(){return {refresh(){}}}',
            }));
          },
        },
      ],
    });
    const css = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components';\n@source '../app/shop';\n@source '../app/products';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const admin =
      (await readFile('app/admin/workspace.css', 'utf8')) +
      (await readFile('app/admin/redesign.css', 'utf8'));
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
    });
    t.after(() => browser.close());
    const origin = 'https://discovery-preview.test';
    for (const width of [360, 1366]) {
      const f = await checkedDiscoveryFixture(t);
      f.sqlite.exec("INSERT INTO user_roles(user_id,role,assigned_at) VALUES('registered-owner','super_admin',1)");
      runtime.DB = f.db;
      const page = await browser.newPage({
        viewport: { width, height: 840 },
        serviceWorkers: 'block',
      });
      const errors: string[] = [];
      page.setDefaultTimeout(7500);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/*', async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        try {
          if (url.pathname === '/bundle.js')
            return route.fulfill({
              contentType: 'text/javascript',
              body: bundle.outputFiles[0].text,
            });
          if (url.pathname === '/api/search/suggestions') {
            const response = await suggestions.GET(new Request(req.url()));
            return route.fulfill({
              contentType: 'application/json',
              status: response.status,
              body: await response.text(),
            });
          }
          if (url.pathname === '/api/admin/control-centre') {
            assert.equal(req.headers()['x-hastabazaar-actor'], 'registered-owner');
            await saveControl(f.db, 'registered-owner', req.postDataJSON());
            return route.fulfill({ json: await controlPanel(f.db) });
          }
          if (url.pathname === '/api/admin/product-publications') {
            const post = req.method() === 'POST';
            const request = new Request(req.url(), {
              method: req.method(),
              headers: { ...req.headers(), origin },
              body: post ? req.postData() : undefined,
            });
            const response = await (post
              ? publication.POST(request)
              : publication.GET(request));
            const body = await response.text();
            if (!response.ok) errors.push(body);
            return route.fulfill({
              contentType: 'application/json',
              status: response.status,
              body,
            });
          }
          if (!req.isNavigationRequest()) return route.abort();
          let html = '<main style="padding:12px"></main>';
          let data: unknown;
          if (url.pathname.startsWith('/products/')) {
            const slug = decodeURIComponent(
              url.pathname.slice('/products/'.length),
            );
            html = renderToStaticMarkup(
              await Product({ params: Promise.resolve({ slug }) }),
            );
            data = {};
          } else if (url.pathname === '/shop') {
            const params: Record<string, string | string[]> = {};
            for (const key of url.searchParams.keys()) {
              const values = url.searchParams.getAll(key);
              params[key] = values.length === 1 ? values[0] : values;
            }
            runtime.gift = null;
            runtime.search = null;
            runtime.sheet = null;
            html = renderToStaticMarkup(
              await Shop({ searchParams: Promise.resolve(params) }),
            );
            data = {
              gift: runtime.gift,
              sheet: runtime.sheet,
              search: runtime.search,
            };
            assert.doesNotMatch(
              html + JSON.stringify(data),
              /Private receipt|private certificate|proof-check/,
            );
          } else
            data =
              url.pathname === '/admin/control-centre'
                ? { initial: await controlPanel(f.db) }
                : { caseId: f.caseId };
          return route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <style>${css}${url.pathname.startsWith('/admin/') ? admin : ''}</style>${html}
          <script>window.data=${JSON.stringify(data).replaceAll('<', '\\u003c')}</script><script src="/bundle.js"></script>`,
          });
        } catch (error) {
          errors.push(String(error));
          return route.fulfill({ status: 500, body: String(error) });
        }
      });
      const fits = async () =>
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
          page.url(),
        );
      async function edit(name: string) {
        await page.goto(origin + '/admin/control-centre');
        await page.getByLabel('Search settings').fill(name);
        await page
          .getByRole('button', { name: 'Manage ' + name, exact: true })
          .click();
        return page.getByRole('dialog', { name, exact: true });
      }
      async function save(name: string) {
        await page
          .getByLabel('Reason for change')
          .fill('Check the buyer choices in this fixture.');
        await page.getByRole('button', { name: 'Preview change' }).click();
        await fits();
        await page.getByRole('button', { name: 'Confirm change' }).click();
        await page.getByText(name + ' saved.', { exact: false }).waitFor();
      }
      try {
        const editIdeas = await edit('Gift ideas by recipient');
        await editIdeas
          .locator('summary')
          .filter({ hasText: 'A friend' })
          .click();
        await editIdeas
          .locator('details[open]')
          .getByLabel('English name')
          .fill('A good friend');
        await editIdeas
          .locator('details[open]')
          .getByLabel('Nepali name')
          .fill('मिल्ने साथी');
        await editIdeas
          .locator('details[open]')
          .getByLabel('Nepali tip')
          .fill('साथीसँग चिया पिउने कप छान्नुहोस्।');
        await editIdeas
          .locator('details[open]')
          .getByLabel('Suggested search')
          .fill('cup');
        await fits();
        await save('Gift ideas by recipient');
        await page.goto(origin + '/admin/review');
        await page.getByText('Verify origin and materials (optional)').click();
        await page.getByLabel('I checked where this item was made').check();
        await page.getByLabel('I checked every material').check();
        await page.getByLabel('I reviewed all product details').check();
        const approve = page.getByRole('button', {
          name: 'Approve & publish',
          exact: true,
        });
        assert.equal(await approve.isDisabled(), true);
        await page
          .getByLabel('Private proof reference')
          .fill('proof-check-567');
        await fits();
        const publicationResult = page.waitForResponse(
          (res) =>
            res.url().endsWith('/api/admin/product-publications') &&
            res.request().method() === 'POST',
        );
        await approve.click();
        assert.equal((await publicationResult).status(), 200);
        await page.goto(origin + '/shop');
        await page.getByText('Find a gift', { exact: true }).click();
        await page
          .getByLabel('Who is it for?')
          .selectOption({ label: 'A good friend' });
        await page.getByLabel('When do you need it?').fill('2031-05-06');
        await page.getByRole('button', { name: 'नेपाली' }).click();
        await page.getByText('साथीसँग चिया पिउने कप छान्नुहोस्।').waitFor();
        assert.equal(
          await page.getByLabel('कसका लागि हो?').inputValue(),
          'friend',
        );
        await page.getByRole('button', { name: '“cup” खोज्नुहोस्' }).click();
        await fits();
        await page.getByRole('button', { name: 'उपहार हेर्नुहोस्' }).click();
        await page.waitForURL(/q=cup/);
        assert.doesNotMatch(page.url(), /friend|2031|recipient|date/);
        await page.getByRole('link', { name: 'Verified origin (1)' }).click();
        await page.waitForURL(/verifiedOrigin=1/);
        await page.getByRole('button', { name: /More filters/ }).click();
        const sheet = page.getByRole('dialog');
        await sheet.getByLabel('Clay (1)').check();
        await sheet.getByLabel('Wood (1)').check();
        await sheet.locator('input[name="maxPrice"]').fill('100000');
        assert.equal(
          await sheet.getByLabel('Verified origin (1)').isChecked(),
          true,
        );
        await fits();
        await sheet
          .getByRole('button', { name: 'Show matching products' })
          .click();
        await page.waitForURL(/material=Wood/);
        const shared = page.url();
        assert.deepEqual(new URL(shared).searchParams.getAll('material'), [
          'Clay',
          'Wood',
        ]);
        await page.getByText('Fictional new cup', { exact: true }).waitFor();
        await fits();
        await page.getByText('Verified origin · Nepal').waitFor();
        const quickFilters = page.locator('[aria-label="Quick filters"]');
        await quickFilters.getByText('Category', { exact: true }).click();
        const addCategory = quickFilters.getByRole('button', { name: /Fictional Cups/ });
        await fits();
        await addCategory.click();
        await page.waitForURL(/category=fictional-cups/);
        const withCategory = new URL(page.url()).searchParams;
        assert.deepEqual(withCategory.getAll('category'), ['fictional-cups']);
        withCategory.delete('category');
        const initial = new URL(shared).searchParams;
        assert.equal(initial.get('maxPrice'), '100000');
        initial.sort();
        withCategory.sort();
        assert.deepEqual([...withCategory], [...initial]);
        await quickFilters.locator('summary').filter({ hasText: 'Fictional Cups' }).click();
        const removeCategory = quickFilters.getByRole('link', { name: /Fictional Cups.*remove filter/ });
        assert.equal(await removeCategory.getAttribute('rel'), 'nofollow');
        await fits();
        await removeCategory.click();
        await page.waitForURL(url => !url.searchParams.has('category'));
        const restored = new URL(page.url()).searchParams;
        restored.sort();
        assert.deepEqual([...restored], [...initial]);
        await page.getByText('Fictional new cup', { exact: true }).waitFor();
        const suggest = page.waitForResponse((res) =>
          res.url().includes('/api/search/suggestions?'),
        );
        await page.getByRole('combobox', { name: 'Search the shop' }).click();
        const suggestionUrl = new URL((await suggest).url());
        assert.deepEqual(suggestionUrl.searchParams.getAll('material'), [
          'Clay',
          'Wood',
        ]);
        assert.equal(suggestionUrl.searchParams.get('verifiedOrigin'), '1');
        await page.getByRole('option', { name: 'Fictional new cup' }).waitFor();
        await fits();
        const filters = await edit('Shop filters and counts');
        await filters
          .getByText('Search and sort names', { exact: true })
          .click();
        await filters
          .getByRole('group', { name: 'Search', exact: true })
          .getByLabel('English name')
          .fill('Look in this shop');
        await filters
          .getByRole('group', { name: 'Sort', exact: true })
          .getByLabel('English name')
          .fill('Arrange results');
        await filters
          .locator('summary')
          .filter({ hasText: 'Category' })
          .click();
        await filters
          .getByRole('group', { name: 'Category', exact: true })
          .getByLabel('English name')
          .fill('Kind of craft');
        await filters
          .getByRole('group', { name: 'Category', exact: true })
          .getByLabel('Nepali name')
          .fill('शिल्पको प्रकार');
        await filters
          .getByRole('button', { name: 'Move Verified origin up' })
          .click();
        await filters
          .locator('summary')
          .filter({ hasText: 'Verified origin' })
          .click();
        const group = filters.getByRole('group', {
          name: 'Verified origin',
          exact: true,
        });
        await group
          .getByLabel('English name')
          .fill('Place of origin checked by staff');
        await group.getByLabel('Nepali name').fill('उत्पत्तिको ठाउँ जाँचिएको');
        await filters
          .locator('summary')
          .filter({ hasText: 'Ready to dispatch' })
          .click();
        await filters
          .getByRole('group', { name: 'Ready to dispatch', exact: true })
          .getByLabel('English name')
          .fill('R'.repeat(48));
        await fits();
        await save('Shop filters and counts');
        await page.goto(shared);
        const quick = page.locator('[aria-label="Quick filters"]');
        await page
          .getByRole('combobox', { name: 'Look in this shop' })
          .waitFor();
        await page.getByLabel('Arrange results').waitFor();
        await quick.getByText('Kind of craft', { exact: true }).waitFor();
        assert.match(
          await quick.locator(':scope > a').first().innerText(),
          /^Place of origin checked by staff \(1\)/,
        );
        await fits();
        await page.getByRole('button', { name: /More filters/ }).click();
        assert.equal(
          await sheet
            .locator('input[type=checkbox]')
            .first()
            .getAttribute('name'),
          'verifiedOrigin',
        );
        assert.equal(
          await sheet.getByLabel(/उत्पत्तिको ठाउँ जाँचिएको/).isChecked(),
          true,
        );
        await sheet
          .getByRole('group', { name: 'Kind of craft · शिल्पको प्रकार' })
          .waitFor();
        await sheet.getByLabel('Arrange results').waitFor();
        await sheet.getByLabel('Look in this shop').waitFor();
        assert.equal(await sheet.getByLabel('Clay (1)').isChecked(), true);
        await fits();
        for (const name of [
          'Shop filters and counts',
          'Gift ideas by recipient',
          'Check product facts',
        ]) {
          const editor = await edit(name);
          await editor.getByLabel('Availability').selectOption('paused');
          await save(name);
        }
        await page.goto(shared);
        assert.equal(
          await page.getByText(/Place of origin checked by staff/).count(),
          0,
        );
        await page.getByText('Find a gift', { exact: true }).click();
        assert.equal(await page.getByLabel('Who is it for?').count(), 0);
        assert.equal(
          await page.getByText(/Verified origin|Checked material/).count(),
          0,
        );
        assert.equal(
          await page.locator('[name=verifiedOrigin],[name=material]').count(),
          0,
        );
        await page.getByText('Fictional new cup', { exact: true }).waitFor();
        await fits();
        const slug = String(
          f.sqlite
            .prepare('SELECT slug FROM products WHERE id=?')
            .get(f.productId)!.slug,
        );
        for (let index = 0; index < 6; index++) {
          const id = 'other-piece-' + index;
          f.sqlite
            .prepare(`INSERT INTO products(id,seller_id,category_id,slug,sku,name_en,description_en,price_paisa,
            inventory_quantity,producer,materials,status,created_at,updated_at,published_at)
            VALUES(?,'registered','cups',?,?,?,'Fictional bowl',20000,1,'Maker','Clay','published',1,1,?)`)
            .run(id, id, id, 'Bowl ' + index, index);
          // The newest item has no public photo. It must not displace an eligible card.
          if (index === 5) continue;
          f.sqlite
            .prepare(`INSERT INTO product_media(id,product_id,object_key,original_name,mime_type,
            size_bytes,alt_en,sort_order,created_at) VALUES(?,?,?,'fixture','image/webp',100,'Fictional bowl',0,1)`)
            .run(id + '-photo', id, 'private/' + id);
        }
        const productPage = origin + '/products/' + encodeURIComponent(slug);
        const cards = page.locator('#more-from-shop a[href^="/products/"]');
        await page.goto(productPage);
        assert.equal(await cards.count(), 4);
        const related = await edit('More from this shop');
        await related.getByLabel('Other products per page').selectOption('5');
        await save('More from this shop');
        await page.goto(productPage);
        assert.equal(await cards.count(), 5);
        assert.equal(await cards.filter({ hasText: 'Bowl 5' }).count(), 0);
        assert.equal(
          await cards.filter({ hasText: 'Fictional new cup' }).count(),
          0,
        );
        await fits();
        const pause = await edit('More from this shop');
        await pause.getByLabel('Availability').selectOption('paused');
        await save('More from this shop');
        await page.goto(productPage + '?relatedLimit=6');
        assert.equal(
          await page
            .locator('#more-from-shop, a[href="#more-from-shop"]')
            .count(),
          0,
        );
        await page
          .getByRole('heading', { name: 'Fictional new cup', exact: true })
          .waitFor();
      } finally {
        await page.close();
        assert.deepEqual(errors, []);
      }
    }
  },
);
