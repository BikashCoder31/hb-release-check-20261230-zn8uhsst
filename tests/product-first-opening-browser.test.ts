import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import postcss from 'postcss';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';

type Opening = 'planned' | 'manual' | 'ask_admin' | 'recheck' | null;
type Screen = 'desk' | 'review' | 'approved';

// Simulate the publication read and its refresh. No real account, order or invoice.
function review(screen: Screen, firstOpening: Opening, published: boolean, stock: number, orders: boolean) {
  const snapshot = {
    answers: { nameEn: 'Clay vase', descriptionEn: 'One handmade vase.', preparationDays: '2', inventoryQuantity: '9',
      condition: 'new', unitContents: 'One vase', packQuantity: '1', price: '800', occasionIds: [] },
    offers: { axes: [], offers: [{ id: 'vase', selection: {}, price: '800', compareAt: '', sku: 'VASE', mediaId: 'photo',
      stockFamilyKey: 'vase', baseUnit: 'piece', unitsPerOffer: '1', included: true, browseOnly: false, stockIntent: '9' }] },
    categoryId: 'pottery', mediaIds: ['photo'], privateReview: {},
    formContext: { version: 1, publishedAt: 0, fields: [], answers: [], issues: [] },
  };
  const now = Date.now();
  return {
    actorId: 'reviewer', sellerId: 'individual-shop', productId: 'vase', canReview: true,
    canPublish: true, canManageAvailability: true, caseState: published ? 'resolved' : 'submitted',
    pendingVersionId: published ? null : 'v1', currentVersionId: published ? 'v1' : null,
    approvedDecisionId: screen === 'approved' && !published ? 'approval' : null,
    approvedOmittedDiscountOfferIds: [], caseRevision: 1, revision: 1, offerRevision: 1,
    category: { categoryId: 'pottery', name: 'Pottery', status: 'available', groups: [], contract: null }, categoryChanged: false, inventoryMapped: true,
    availability: { ownerPaused: false, ownerWithdrawn: false, staffWithdrawn: false },
    operationalStock: [{ offerId: 'vase', revision: 1, available: stock, reserved: 0, paused: false, needsReconfirmation: false }],
    presentation: {
      sellerName: 'Sample Pottery', firstOpening, orders, sellerCanPublish: true, variantPricing: true,
      listing: published ? { visible: true, canOrder: orders && stock > 0, unchecked: 0 } : null,
      submittedAt: now - 30000, observedAt: now, dueAt: now + 600000, occasionNames: [],
      history: [], discountHistory: [], occasionsUnavailable: false,
    },
    uploads: [{ id: 'photo', mimeType: 'image/webp', originalName: 'vase.webp' }],
    currentUploads: [], priceReferences: [], priceHistory: [],
    candidate: { versionId: 'v1', offerVersionId: 'offers', workspaceVersionId: 'draft', snapshot },
  };
}

void test('first shop opening is explained without skipping product review and reflects the refreshed listing', { timeout: 90000 }, async () => {
  const bundle = await build({
    stdin: { sourcefile: 'first-opening.tsx', loader: 'tsx', resolveDir: process.cwd(), contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ProductPublicationReview} from './components/admin/product-publication-review';
      const approval = {title:'Clay vase', sellerName:'Sample Pottery', approvedAt:Date.now(), pricePaisa:80000, photoId:'photo', hasPreviousVersion:false};
      createRoot(document.getElementById('root')).render(<ProductPublicationReview actorId="reviewer" caseId="first"
        desk={location.pathname==='/desk'} approval={location.pathname==='/approved'?approval:undefined}/>);
    ` },
    plugins: [{ name: 'fixture', setup(builder) {
      stubFixtureImage(builder);
      stubFixtureLink(builder);
      builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'router', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export function useRouter(){return {refresh(){}}}' }));
    } }],
    bundle: true, write: false, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
  });
  const css = await postcss([tailwind()]).process((await readFile('app/globals.css','utf8'))
    .replace("@import 'tailwindcss';", "@import 'tailwindcss' source(none);\n@source '../components';"), { from: 'app/globals.css' });
  const styles = [css.css, await readFile('app/admin/workspace.css', 'utf8'), await readFile('app/admin/redesign.css', 'utf8')].join('\n');
  const photo = await readFile('public/homepage/category-pottery.webp');
  const runtime = await import(process.env.PLAYWRIGHT_MODULE || 'playwright') as typeof import('playwright');
  const browser = await runtime.chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const writes: string[] = [];
    let data = review('desk', 'planned', false, 9, false);
    let refreshed = data;
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== 'https://product-opening.test') return route.abort();
      if (request.method() === 'POST') {
        const { action, checks, caseId, versionId } = request.postDataJSON();
        writes.push(action);
        assert.equal(url.pathname, '/api/admin/product-publications');
        assert.equal(caseId, 'first');
        assert.equal(versionId, 'v1');
        if (action === 'publish_approved') assert.equal(checks, null);
        else assert.deepEqual(checks, { sameItem: true, accurateCover: true, eligibilityEvidence: [] });
        data = refreshed;
        return route.fulfill({ json: { productId: 'vase', versionId: 'v1', revision: 2, caseRevision: 2,
          outcome: action === 'approve_only' ? 'approved' : 'published' } });
      }
      if (request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div class="admin-shell" style="display:block"><div id="root" class="admin-workspace" style="max-width:850px;margin:auto;padding:12px"></div></div><script src="/entry.js"></script>' });
      if (url.pathname === '/entry.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
      if (url.pathname === '/style.css') return route.fulfill({ contentType: 'text/css', body: styles });
      if (url.pathname.startsWith('/api/seller/product-intakes/media/')) return route.fulfill({ contentType: 'image/webp', body: photo });
      if (url.pathname === '/api/admin/product-publications') return route.fulfill({ json: data });
      return route.abort();
    });
    const open = async (screen: Screen, firstOpening: Opening, stock = 9, paused = false, discount?: 'proposed' | 'verified') => {
      data = review(screen, firstOpening, false, stock, false);
      if (discount) {
        Object.assign(data.candidate.snapshot.answers, { price: '300', returnEligible: 'no' });
        Object.assign(data.candidate.snapshot.offers.offers[0], { price: '300', compareAt: '500' });
        Object.assign(data.candidate.snapshot, { priceRequest: { input: { offerId: 'vase', note: 'See the dated sample catalogue.' } } });
        if (discount === 'verified') Object.assign(data, {
          priceReferences: [{ offerId: 'vase', decision: 'approved', sellingPaisa: 30000, comparePaisa: 50000 }],
        });
      }
      data.availability.ownerPaused = paused;
      await page.goto('https://product-opening.test/' + screen);
      const button = page.getByRole('button', { name: screen === 'approved' ? 'Publish now' : 'Approve & publish', exact: true });
      await button.waitFor();
      return button;
    };
    const body = () => page.locator('body').innerText();
    const shopLink = page.locator('a[href="/admin/sellers/individual-shop#seller-live-trading"]:visible');
    const shots = process.env.HB_OPENING_PRODUCT_SHOTS;
    for (const screen of ['desk', 'review', 'approved'] as const) {
      const publish = await open(screen, 'planned');
      for (const width of [390, 820, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (shots) await page.screenshot({ path: shots + '-' + screen + '-' + width + '.png', fullPage: true });
      }
      assert.equal(await publish.isDisabled(), true);
      assert.match(await body(), /Publishing confirms the price/);
      assert.match(await body(), /company approval.+automatically/);
      if (screen === 'approved') {
        assert.doesNotMatch(await body(), /Approve for later/);
        await page.getByLabel('Review note').fill('I checked this price and the approved details.');
      } else {
        assert.match(await body(), /Approve for later.+keeps orders off/);
        assert.equal(await page.getByRole('checkbox').count(), 1);
        await page.getByRole('checkbox', { name: 'I reviewed all product details' }).check();
      }
      assert.equal(await publish.isEnabled(), true);
      assert.deepEqual(writes, []);
    }
    await open('desk', 'planned', 0);
    assert.match(await body(), /confirm stock/i);
    assert.doesNotMatch(await body(), /opens the shop automatically/);
    await open('review', 'planned', 9, true);
    assert.match(await body(), /seller has paused orders/);
    assert.doesNotMatch(await body(), /opens the shop automatically/);
    await open('review', 'manual');
    for (const width of [390, 820, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.match(await body(), /Manual shop opening/);
      assert.equal(await shopLink.count(), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (shots) await page.screenshot({ path: shots + '-manual-' + width + '.png', fullPage: true });
    }
    await open('review', 'ask_admin');
    assert.match(await body(), /Ask a Super Admin/);
    assert.equal(await shopLink.count(), 0);
    await open('desk', null);
    assert.doesNotMatch(await body(), /company approval/);
    await open('desk','recheck');
    assert.match(await body(), /A Super Admin needs to check this shop again/);
    assert.doesNotMatch(await body(), /opens the shop automatically/);
    for (const screen of ['desk', 'review'] as const) {
      for (const discount of ['proposed', 'verified'] as const) {
        const publish = await open(screen, null, 9, false, discount);
        for (const width of [390, 820, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          if (shots) await page.screenshot({ path: shots + '-' + screen + '-' + discount + '-' + width + '.png', fullPage: true });
        }
        assert.equal(await publish.isDisabled(), true);
        assert.match(await body(), /315/);
        assert.match(await body(), /See the dated sample catalogue\./);
        const check = page.getByRole('link', { name: 'Check old price', exact: true });
        if (discount === 'proposed') {
          assert.match(await body(), /Old price to check · NPR 500/);
          assert.match(await body(), /If verified · 37% OFF · Save NPR 185/);
          assert.match(await body(), /Approval leaves out 1 unverified discount/);
          if (screen === 'desk') {
            assert.equal(await check.getAttribute('href'), '/admin/products/publications/first#original-price-evidence');
          }
          await check.click();
          await page.getByRole('heading', { name: 'Review prices before discount' }).waitFor();
          assert.equal(await page.locator('summary:focus').innerText(), 'Check a discount');
        } else {
          assert.equal(await check.count(), 0);
          assert.doesNotMatch(await body(), /If verified|Approval leaves out/);
          assert.equal(await page.locator('td s').innerText(), '500');
          assert.match(await body(), /37% OFF · Save NPR 185/);
        }
        assert.deepEqual(writes, []);
      }
    }
    const approve = await open('desk', 'planned');
    refreshed = review('approved', 'planned', false, 9, false);
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Approve for later' }).click();
    await page.getByText('Approved for later. Publish this version when it is ready.').waitFor();
    assert.doesNotMatch(await body(), /Open for orders/);
    assert.deepEqual(writes, ['approve_only']);
    refreshed = review('desk', null, true, 9, true);
    await approve.click();
    await page.getByText('Visible to shoppers · Open for orders').waitFor();
    assert.doesNotMatch(await body(), /Publishing confirms the price/);
    if (shots) await page.screenshot({ path: shots + '-opened.png', fullPage: true });
    for (const [orders, stock] of [[true, 9], [false, 9], [true, 0]] as const) {
      const publish = await open('approved', 'planned');
      refreshed = review('approved', orders ? null : 'manual', true, stock, orders);
      await page.getByLabel('Review note').fill('I checked the approved product and stock.');
      await publish.click();
      await page.getByText('This exact version is published.', { exact: false }).first().waitFor();
      assert.doesNotMatch(await body(), /Publishing confirms the price/);
      assert.equal((await body()).includes('Open for orders'), orders && stock > 0);
      assert.equal(await shopLink.count(), orders ? 0 : 1);
      if (shots && !orders) await page.screenshot({ path: shots + '-closed.png', fullPage: true });
    }
    assert.deepEqual(writes, ['approve_only', 'approve_and_publish', 'publish_approved', 'publish_approved', 'publish_approved']);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
