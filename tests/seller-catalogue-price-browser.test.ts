import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import { Children, isValidElement, type ComponentProps } from 'react';
import type { ProductCatalogue } from '../components/seller/product-catalogue';
import { getProductWorkspace, saveProductWorkspace } from '../lib/products/intake-workspace';
import { getProductPublicationReview, reviewProductPublication } from '../lib/products/publication';
import { VARIANT_PRICING_CAPABILITY } from '../lib/products/variant-pricing';
import { readControl } from '../lib/control-centre/access';
import { saveControl } from '../lib/control-centre/management';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import { productPublicationFixture, publicationSnapshot } from './helpers/product-publication-fixture';

declare global {
  var cataloguePriceDb: D1Database;
}
const serverStubs: Record<string, string> = {
  'cloudflare:workers': 'export const env={get DB(){return globalThis.cataloguePriceDb}}',
  '@/lib/auth/seller-center': `export class SellerCenterAuthorizationError extends Error{}
    export async function requireSellerCenterApi(){return {userId:'registered-owner',sellerId:'registered',approvedSeller:true}}
    export const requireSellerCenterPage=requireSellerCenterApi;`,
  'next/link': 'export default function Link(){}',
  '@/components/seller/applicant-section': 'export function ApplicantSection(){}',
  '@/components/seller/workspace-ui': 'export function SellerEmpty(){}',
  '@/components/seller/product-catalogue': 'export function ProductCatalogue(){}',
};
registerHooks({
  resolve(specifier, context, next) {
    const source = Object.hasOwn(serverStubs, specifier) && serverStubs[specifier];
    return source
      ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
      : next(specifier, context);
  },
});

async function catalogue(status: string, productId: string) {
  const page = await import('../app/seller/products/page');
  const tree = await page.default({ searchParams: Promise.resolve({ status }) });
  for (const child of Children.toArray(tree.props.children)) {
    if (!isValidElement<ComponentProps<typeof ProductCatalogue>>(child) || !child.props.rows) continue;
    const row = child.props.rows.find((item) => item.id === productId);
    assert.ok(row, 'Published product is available in ' + status);
    return { row, ownerId: child.props.ownerId, pricing: child.props.pricing };
  }
  assert.fail('Missing Products list for ' + status);
}

for (const fixed of [true, false])
  void test(
    fixed
      ? 'Products keeps a single choice simple and blocks a stale price request'
      : 'Products lets a seller request a price for one published choice and retry without sending private edits',
    async (t) => {
      const matrix = publicationSnapshot().offers;
      Object.assign(matrix.offers[0], { price: '300', sku: 'KEY-PINK' });
      if (!fixed) {
        matrix.axes = [
          {
            id: 'colour',
            label: 'Colour',
            values: [
              { id: 'pink', label: 'Pink' },
              { id: 'blue', label: 'Blue' },
            ],
          },
        ];
        matrix.offers[0].selection = { colour: 'pink' };
        matrix.offers.push({
          ...matrix.offers[0],
          id: 'blue',
          selection: { colour: 'blue' },
          price: '320',
          sku: 'KEY-BLUE',
          stockFamilyKey: 'blue',
        });
      }
      const name = 'Flower doll key ring';
      const f = await productPublicationFixture(fixed ? '500' : '', Date.now() - 60000, true, matrix, [], {
        nameEn: name,
        unitContents: 'One key ring',
        returnEligible: 'no',
      });
      t.after(() => f.dispose());
      globalThis.cataloguePriceDb = f.db;
      Object.assign(f.db, { [VARIANT_PRICING_CAPABILITY]: true });
      const api = await import('../app/api/seller/product-publications/route');
      const initial = await getProductPublicationReview(f.db, 'reviewer', f.sent.caseId);
      await reviewProductPublication(
        f.db,
        {
          actorId: 'reviewer',
          requestId: crypto.randomUUID(),
          expectedRevision: String(initial.revision),
          now: f.now + 4,
        },
        {
          ...(fixed ? { omitDiscountOfferIds: ['cup'] } : {}),
          caseId: f.sent.caseId,
          versionId: initial.candidate.versionId,
          expectedCaseRevision: String(initial.caseRevision),
          action: 'approve_and_publish',
          reason: 'Reviewed the fictional key ring, choices and cover.',
          checks: { sameItem: true, accurateCover: true, eligibilityEvidence: [] },
        },
      );
      const privateInput = structuredClone(f.input);
      privateInput.answers.nameEn = 'Private title';
      privateInput.offers.offers[0].price = '900';
      const unfinished = await saveProductWorkspace(
        f.db,
        {
          ...f.ctx,
          requestId: 'unfinished-private-entries',
          expectedRevision: String(f.attached.revision),
          now: f.now + 5,
        },
        privateInput,
      );
      const { row, ownerId, pricing } = await catalogue('published', initial.productId);
      assert.equal(ownerId, f.ctx.actorId);
      assert.equal(row.priceDraftId, f.attached.id);
      assert.equal(row.pricePaisa, 30000);
      // Keep the fixture's image, stock and readiness independent of other shop workflows.
      const sample = { ...row, sku: 'HB-RING', primaryMediaId: null, inventoryQuantity: 18, orderingEnabled: true };
      const bundle = await build({
        stdin: {
          resolveDir: process.cwd(),
          loader: 'tsx',
          contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { ProductCatalogue } from './components/seller/product-catalogue';
    createRoot(document.querySelector('main')).render(<>
      <h1 className="mb-4 text-3xl">Products</h1>
      <ProductCatalogue {...${JSON.stringify({ rows: [sample], ownerId, pricing })}} />
    </>);
  `,
        },
        plugins: [
          {
            name: 'catalogue-fixture',
            setup(context) {
              stubFixtureImage(context);
              stubFixtureLink(context);
              context.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
              context.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
                contents: 'export function useRouter(){return {refresh(){}}}',
              }));
            },
          },
        ],
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
        define: { 'process.env.NODE_ENV': '"production"' },
      });
      const css = await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components';\n@source inline('mx-auto max-w-6xl p-4 mb-4 text-3xl');",
        ),
        { from: 'app/globals.css' },
      );
      const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
      t.after(() => browser.close());
      const page = await browser.newPage({ timezoneId: 'Asia/Kathmandu' });
      page.setDefaultTimeout(5000);
      const errors: string[] = [],
        writes: Record<string, unknown>[] = [];
      let reads = 0;
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('**/*', async (route) => {
        const request = route.request(),
          url = new URL(request.url());
        if (url.origin !== 'http://localhost:3018') return route.abort();
        if (url.pathname === '/seller/products')
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><main class="mx-auto max-w-6xl p-4"></main><script src="/app.js"></script></body></html>',
          });
        if (url.pathname === '/app.js')
          return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
        if (url.pathname === '/style.css') return route.fulfill({ contentType: 'text/css', body: css.css });
        if (url.pathname !== '/api/seller/product-publications') return route.abort();
        const method = request.method(),
          headers = request.headers();
        assert.equal(headers['x-hastabazaar-actor'], f.ctx.actorId);
        if (method === 'POST') writes.push(request.postDataJSON());
        else reads++;
        const response = await (method === 'POST' ? api.POST : api.GET)(
          new Request(url, { method, headers, body: request.postData() }),
        );
        const body = await response.text();
        if (!response.ok) errors.push(body);
        if (!fixed && method === 'POST' && writes.length === 1) return route.abort();
        return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body });
      });
      const capture = async (name: string) => {
        if (process.env.HB_PRICE_SHOTS)
          await page.screenshot({
            path: process.env.HB_PRICE_SHOTS + '/' + (fixed ? 'fixed-' : '') + name + '.png',
            animations: 'disabled',
          });
      };
      const open = page.getByRole('button', { name: 'Change price for ' + name });
      const sell = page.getByLabel('Your selling price'),
        original = page.getByLabel('Price before discount');
      const send = page.getByRole('button', { name: 'Send price for review' });
      await page.goto('http://localhost:3018/seller/products');
      await page.getByRole('table').waitFor();
      assert.equal(reads, 0);
      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 950 });
        await page.getByRole('heading').click();
        await capture('products-' + width);
        await open.click();
        assert.equal(await sell.inputValue(), '300');
        assert.equal(await original.inputValue(), '');
        assert.ok(await send.isDisabled());
        const choice = page.getByLabel('Product choice');
        if (fixed) assert.equal(await choice.count(), 0);
        else {
          await choice.selectOption('blue');
          assert.equal(await sell.inputValue(), '320');
          await choice.selectOption('cup');
        }
        await original.fill('310');
        assert.ok(await send.isDisabled());
        await original.fill('500');
        await page
          .getByText(/37% off/i)
          .first()
          .waitFor();
        assert.ok(await send.isEnabled());
        assert.ok(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth));
        await capture('change-' + width);
        if (fixed && width === 820) {
          const prices = {
            key: 'prices', currentStart: null, starts: null,
            reason: 'Check a change while the seller is editing.',
          };
          await saveControl(f.db, 'reviewer', { ...prices, revision: null, rule: { mode: 'paused', shops: [], checks: [] } });
          await send.click();
          await page.getByText(/Price-only requests are off/).waitFor();
          assert.equal(await send.count(), 0);
          assert.equal(writes.length, 0);
          const { setting } = await readControl(f.db, 'prices');
          await saveControl(f.db, 'reviewer', { ...prices, revision: setting.revision, rule: { mode: 'on', shops: [], checks: [] } });
        }
        if (fixed && width === 390) {
          await saveProductWorkspace(
            f.db,
            { ...f.ctx, requestId: 'other-tab', expectedRevision: String(unfinished.revision), now: f.now + 6 },
            { ...privateInput, answers: { ...privateInput.answers, descriptionEn: 'A new private description.' } },
          );
          await send.click();
          await page.getByText(/This product changed/).waitFor();
          assert.equal(writes.length, 0);
        }
        if (width !== 1440) {
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
        }
      }
      assert.equal(writes.length, 0);
      if (fixed) {
        await original.fill('');
        assert.ok(await send.isDisabled());
        await sell.fill('350');
        assert.ok(await send.isEnabled());
      }
      await send.click();
      if (!fixed) await page.getByRole('button', { name: 'Retry this price request' }).click();
      await page.getByText('Price sent for review.').waitFor();
      assert.equal(writes.length, fixed ? 1 : 2);
      if (!fixed) assert.deepEqual(writes[0], writes[1]);
      assert.equal(writes[0].price, fixed ? '350' : '300');
      assert.equal(writes[0].compareAt, fixed ? '' : '500');
      assert.equal(writes[0].offerId, 'cup');
      const after = await getProductWorkspace(f.db, f.ctx.actorId, f.attached.id);
      assert.equal(after.answers.nameEn, 'Private title');
      assert.equal(after.offers.offers[0].price, '900');
      assert.equal(after.publication!.current!.offers[0].compareAt, '');
      for (const filter of ['published', 'pending']) {
        const updated = await catalogue(filter, initial.productId);
        assert.equal(updated.row.displayStatus, 'under_review');
        assert.equal(updated.row.pricePaisa, 30000);
      }
      await page.reload();
      await open.click();
      await page.getByText('A change is already in review.').waitFor();
      assert.equal(await send.count(), 0);
      assert.deepEqual(errors, []);
    },
  );
