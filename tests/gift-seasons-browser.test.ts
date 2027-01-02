import { giftSeasonFixture } from './helpers/gift-season-fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import { arrangeOccasions, readSeasonSettings } from '../lib/catalog/gift-seasons';
import { getCategoryDetailGroups } from '../lib/products/category-contracts';
import { readDiscoveryCategories, readDiscoveryOccasions } from '../lib/catalog/taxonomy-discovery';
import { listManagedTaxonomy } from '../lib/db/repositories/catalog-admin';
import { listActiveCategories, listActiveOccasions, listPublishedProducts } from '../lib/db/repositories/products';
import { readDiscoveryReport } from '../lib/catalog/discovery-report';
import { controlPanel, saveControl } from '../lib/control-centre/management';

void test('English category and occasion edits reach Seller Studio, the gift guide, directories, filters and matching products at both widths', async t => {
  const bundle = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ControlCentre } from './components/admin/control-centre';
      import { CatalogManager } from './components/admin/catalog-manager';
      import { GiftFinder } from './components/catalog/gift-finder';
      import { TaxonomyDirectory } from './components/catalog/taxonomy-directory';
      import { CatalogueFilters } from './components/catalog/catalog-filters';
      import { ProductIntakeWorkspace } from './components/seller/product-intake-workspace';
      import { ProductSubmissionForm } from './components/seller/product-submission-form';
      import { ProductClassificationForm } from './components/admin/product-classification-form';
      const props = window.data;
      const render = {
        '/admin/control-centre': <ControlCentre {...props} />,
        '/admin/catalog': <CatalogManager {...props} initialTab={new URLSearchParams(location.search).get('view') || 'categories'} canManageParents canSetDefaults />,
        '/admin/classification': <ProductClassificationForm {...props} productId="cup" categoryId="cups" occasionIds={[]} />,
        '/seller': <ProductIntakeWorkspace {...props} actorId="registered-owner" studio />,
        '/maker': <ProductSubmissionForm {...props} workspaceMode="maker" />,
        '/categories': <TaxonomyDirectory kind="category" {...props} />,
        '/shop': <GiftFinder {...props} today="2026-09-02" />,
        '/filters': <CatalogueFilters {...props} query="" selectedCategories={[]} selectedOccasions={[]}
          config={{formId:'catalog.filters',fields:[]}} sort="relevance" />,
        '/occasions': <TaxonomyDirectory kind="occasion" {...props} />,
      };
      createRoot(document.querySelector('main')).render(render[location.pathname]);
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'season-fixture', setup(b) {
      stubFixtureImage(b); stubFixtureLink(b);
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'nav', namespace: 'season' }));
      b.onResolve({ filter: /^@\/components\/forms\/form-config-client$/ }, () => ({ path: 'config', namespace: 'season' }));
      b.onLoad({ filter: /.*/, namespace: 'season' }, ({ path }) => ({ contents: path === 'nav'
        ? 'export function useRouter(){return {refresh:()=>location.reload()}}'
        : 'export function usePublishedFormConfig(formId){return {canSubmit:true,config:{formId,version:window.version,fields:[]}}}' }));
    }}],
  });
  const css = (await postcss([tailwind()]).process((await readFile('app/globals.css', 'utf8')).replace("@import 'tailwindcss';",
    "@import 'tailwindcss' source(none);\n@source '../components';"), { from: 'app/globals.css' })).css;
  const admin = await readFile('app/admin/workspace.css', 'utf8') + await readFile('app/admin/redesign.css', 'utf8');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  for (const width of [320, 1280]) {
    const f = await giftSeasonFixture(t);
    f.sqlite.prepare("UPDATE categories SET name_ne=? WHERE id='cups'").run('चियाका कप');
    f.sqlite.prepare("UPDATE occasions SET name_ne=? WHERE id='fest'").run(f.body.nameNe);
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const now = Date.parse('2026-09-02T00:00:00+05:45');
    const boot = async (pathname: string) => {
      if (pathname === '/admin/control-centre') return { actor: 'reviewer', initial: await controlPanel(f.db) };
      if (pathname === '/admin/catalog') return {
        ...await listManagedTaxonomy(f.db),
        giftTools: { actorId: 'reviewer', settings: await readSeasonSettings(f.db), report: await readDiscoveryReport(f.db, 'reviewer') },
      };
      if (pathname === '/occasions') {
        const { entries, groups, featured, priceCaps } = await readDiscoveryOccasions(f.db, now);
        return { entries, occasionGroups: groups, featuredOccasion: featured, priceCaps };
      }
      const occasions = await listActiveOccasions(f.db);
      const categories = await listActiveCategories(f.db);
      if (pathname === '/categories') return { entries: await readDiscoveryCategories(f.db), occasionLinks: occasions };
      if (pathname === '/seller') return { categories, occasions, initialCategoryModel: await getCategoryDetailGroups(f.db, null) };
      return { categories, occasions, ...await arrangeOccasions(f.db, occasions, now) };
    };
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== f.origin) return route.abort();
      if (url.pathname === '/api/seller/product-intakes/workspace' && req.method() === 'GET')
        return route.fulfill({ json: url.searchParams.has('categories')
          ? { categories: await listActiveCategories(f.db) }
          : await getCategoryDetailGroups(f.db, url.searchParams.get('categoryId') || null) });
      if (url.pathname === '/api/admin/control-centre') {
        assert.equal(req.headers()['x-hastabazaar-actor'], 'reviewer');
        await saveControl(f.db, 'reviewer', req.postDataJSON());
        return route.fulfill({ json: await controlPanel(f.db) });
      }
      if (url.pathname === '/api/admin/catalog') {
        const response = await f.POST(new Request(url, { method: 'POST', headers: { ...req.headers(), origin: f.origin }, body: req.postData() }));
        return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
      }
      if (url.pathname === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
      if (!req.isNavigationRequest()) return route.abort();
      const data = await boot(url.pathname);
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
        <style>${css}${url.pathname.startsWith('/admin/') ? admin : ''}</style><main style="padding:12px"></main>
        <script>window.version=${f.body.formVersion};window.data=${JSON.stringify(data).replaceAll('<','\\u003c')}</script><script src="/bundle.js"></script>` });
    });
    const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, page.url());
    await page.goto(f.origin + '/admin/catalog');
    await page.getByRole('button', { name: 'Edit Fictional Cups', exact: true }).click();
    const category = page.getByRole('dialog', { name: 'Edit Fictional Cups' });
    await category.getByLabel('Category name').fill('Tea cups');
    assert.equal(await category.getByLabel('Nepali name').count(), 0);
    await fits();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/admin/catalog'));
    await category.getByRole('button', { name: 'Save entry' }).click();
    assert.equal((await saved).status(), 201);
    await page.getByRole('button', { name: 'Edit Tea cups', exact: true }).waitFor();
    assert.equal(await page.getByText('चियाका कप', { exact: true }).count(), 0);
    assert.equal(f.sqlite.prepare("SELECT name_ne FROM categories WHERE id='cups'").get()?.name_ne, 'चियाका कप');
    for (const preview of ['Seller form', 'Search filters']) {
      await page.getByRole('button', { name: preview, exact: true }).click();
      await page.getByRole('dialog').getByText('Tea cups', { exact: true }).waitFor();
      await fits();
      await page.keyboard.press('Escape');
    }
    await page.goto(f.origin + '/admin/catalog?view=occasions#gift-seasons');
    await page.getByText('Gift discovery report', { exact: true }).click();
    await page.getByText(/Visits are off/).waitFor();
    await fits();
    await page.getByRole('button', { name: 'Edit Test Festival' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Test Festival' });
    await dialog.getByLabel('Gift occasion name').fill(f.body.nameEn);
    assert.equal(await dialog.getByLabel('Nepali name').count(), 0);
    await dialog.getByText('Group and gift season').click();
    assert.equal(await dialog.locator('[name="season.nepali"]').count(), 0);
    for (const [key, value] of Object.entries(f.body.season).filter(([field]) => field !== 'nepali'))
      await dialog.locator('[name="season.' + key + '"]').fill(value);
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    await dialog.getByRole('button', { name: 'Save entry' }).click();
    const confirmation = page.getByRole('dialog', { name: 'Save gift season?' });
    await confirmation.getByText(/Festivals/).waitFor();
    const completed = page.waitForResponse(response => response.url().endsWith('/api/admin/catalog'));
    await confirmation.getByRole('button', { name: 'Save gift season' }).click();
    const response = await completed;
    assert.equal(response.status(), 201);
    await page.getByRole('button', { name: 'Edit Seasonal Festival' }).waitFor();
    assert.equal(f.sqlite.prepare("SELECT name_ne FROM occasions WHERE id='fest'").get()?.name_ne, f.body.nameNe);
    await page.getByText('Recent season changes').click();
    await page.getByText(/Show the festival near the holiday/).waitFor();
    for (const path of ['/seller', '/maker', '/admin/classification', '/filters']) {
      await page.goto(f.origin + path);
      await page.getByRole('checkbox', { name: /Seasonal Festival/ }).waitFor();
      if (path === '/filters') {
        await page.getByRole('checkbox', { name: 'Tea cups' }).waitFor();
      } else {
        await page.locator('option[value=cups]').waitFor({ state: 'attached' });
        assert.equal(await page.locator('option[value=cups]').textContent(), 'Tea cups');
      }
      assert.doesNotMatch(await page.locator('body').innerText(), /[\u0900-\u097f]/u);
      assert.equal(await page.getByText(/Private holiday/).count(), 0);
      await fits();
    }
    await page.goto(f.origin + '/categories');
    const card = page.locator('a[href="/shop?category=fictional-cups"]');
    await card.getByText('Tea cups', { exact: true }).waitFor();
    assert.equal(await card.getByText('चियाका कप', { exact: true }).count(), 0);
    await fits();
    await page.goto(f.origin + '/occasions');
    await page.getByRole('heading', { name: /Gifts for Seasonal Festival/ }).waitFor();
    await page.getByRole('heading', { name: 'Festivals' }).waitFor();
    await fits();
    await page.goto(f.origin + '/shop');
    await page.getByText('Find a gift', { exact: true }).click();
    await page.locator('select[name=category]').selectOption({ label: 'Tea cups' });
    await page.getByRole('button', { name: /Seasonal Festival/ }).click();
    assert.equal(await page.locator('select[name=occasion]').inputValue(), f.body.slug);
    assert.equal(await page.locator('optgroup[label="Festivals"]').count(), 1);
    await fits();
    await page.getByRole('button', { name: 'Show gifts' }).click();
    await page.waitForURL(/occasion=test-festival/);
    const url = new URL(page.url());
    assert.equal(url.searchParams.get('category'), 'fictional-cups');
    assert.ok((await listPublishedProducts(f.db, { categorySlugs: url.searchParams.getAll('category'),
      occasionSlugs: url.searchParams.getAll('occasion') })).some(row => row.id === f.productId));
    for (const name of ['Gift seasons', 'Gift discovery reports']) {
      await page.goto(f.origin + '/admin/control-centre');
      await page.getByLabel('Search settings').fill(name);
      await page.getByRole('button', { name: 'Manage ' + name, exact: true }).click();
      await page.getByLabel('Availability').selectOption('paused');
      await page.getByLabel('Reason for change').fill('Check that this gift control can be paused');
      await page.getByRole('button', { name: 'Preview change' }).click();
      await fits();
      await page.getByRole('button', { name: 'Confirm change' }).click();
      await page.getByText(name + ' saved.', { exact: false }).waitFor();
    }
    await page.goto(f.origin + '/admin/catalog?view=occasions');
    await page.getByText(/Gift seasons are paused/).waitFor();
    assert.equal(await page.getByText('Gift discovery report', { exact: true }).count(), 0);
    await page.goto(f.origin + '/shop');
    await page.getByText('Find a gift', { exact: true }).click();
    assert.equal(await page.getByRole('group', { name: 'In season now' }).count(), 0);
    assert.equal(await page.locator('option[value=test-festival]').count(), 1);
    assert.deepEqual(errors, []);
    await page.close();
  }
});
