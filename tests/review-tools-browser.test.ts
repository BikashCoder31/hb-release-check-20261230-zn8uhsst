import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { showControl } from '../lib/control-centre/access';
import { createProductReview, moderateProductReview } from '../lib/db/repositories/customers';
import { helpfulStates, ownReviewTools, pendingReviewEdits, reviewGallery, reviewReminders } from '../lib/reviews/tools';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import { deliveredLiveFinancialFixture } from './helpers/live-financial-lifecycle-fixture';
import { seedCheckoutBuyer } from './helpers/checkout-contact';

const origin = 'https://review-tools.test';
const state = {db: null as D1Database | null, actor: '', bucket: null as R2Bucket | null};
Object.assign(globalThis, {reviewToolFixture: state});
registerHooks({resolve(specifier, context, next) {
  const replacements: Record<string, string> = {
    'cloudflare:workers': 'const s=globalThis.reviewToolFixture;export const env={get DB(){return s.db},get MEDIA(){return s.bucket},HASTABAZAAR_RUNTIME_ENV:"test"}',
    '@/app/auth': 'export async function getAuthenticatedUser(){const userId=globalThis.reviewToolFixture.actor;return {userId,email:userId+"@local.hastabazaar.test"}};export const requireAuthenticatedUser=getAuthenticatedUser;',
    'next/navigation': 'export function redirect(){throw Error("Unexpected sign-in")} export function notFound(){throw Error("Unexpected page")}',
  };
  return replacements[specifier] ? {url: 'data:text/javascript,' + encodeURIComponent(replacements[specifier]), shortCircuit: true}
    : next(specifier, context);
}});

void test('owner, shopper, staff and Control Centre use the review tools on narrow and wide screens', {timeout: 180000}, async () => {
  const [actions, decisions, photos] = await Promise.all([import('../app/api/reviews/[id]/actions/route'),
    import('../app/api/admin/reviews/[id]/edit/route'), import('../app/api/review-photos/[id]/route')]);
  const bundle = await build({stdin: {resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {HelpfulVote,BuyerReviewEdit,PrivateScores,ModerateEdit,ReviewReminder} from './components/commerce/review-tools';
    import {ReviewGallery} from './components/commerce/review-gallery';
    import {ControlCentre} from './components/admin/control-centre';
    const p=window.fixture;
    createRoot(document.querySelector('main')).render(
      p.panel ? <ControlCentre initial={p.panel} actor="reviewer"/> :
      p.order ? (p.show ? <ReviewReminder actorId={p.actor} orderId={p.order} orderNumber="TEST-1" previous={null}/> : <p>My orders</p>) :
      p.review ? <><BuyerReviewEdit actorId={p.actor} enabled={true} review={p.review}/>
        <PrivateScores itemId={p.item} actorId={p.actor} saved={p.quality}/></> :
      p.draft ? <ModerateEdit actorId={p.actor} id={p.id} draft={p.draft}/> :
      <>{p.gallery && <ReviewGallery gallery={p.gallery} path="/shop"/>}
        <HelpfulVote actorId={p.actor} initial={p.vote} id={p.id} enabled={p.enabled}/></>
    );`}, write: false, bundle: true, platform: 'browser', format: 'iife', define: {'process.env.NODE_ENV': '"production"'},
    plugins: [{name: 'fixture', setup(bundler) { stubFixtureLink(bundler); stubFixtureImage(bundler); }}]});
  const css = (await postcss([tailwind()]).process((await readFile('app/globals.css', 'utf8')).replace("@import 'tailwindcss';",
    "@import 'tailwindcss' source(none);\n@source '../components/commerce';\n@source '../components/admin/control-centre.tsx';"),
  {from: 'app/globals.css'})).css;
  const browser = await chromium.launch({headless: true, executablePath: process.env.CHROME_PATH || undefined});
  try {
    for (const width of [360, 1366]) {
      const f = await deliveredLiveFinancialFixture();
      const page = await browser.newPage({viewport: {width, height: 850}, serviceWorkers: 'block'});
      try {
        const voter = 'review-browser-shopper';
        await seedCheckoutBuyer(f.db, voter, voter + '@local.hastabazaar.test', '9811178999');
        f.sqlite.exec("UPDATE users SET auth_subject=id WHERE id='reviewer'");
        state.db = f.db;
        const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO8iMyYAAAAASUVORK5CYII=', 'base64');
        let onRead = async () => {};
        state.bucket = {async get() {
          await onRead();
          return {body: new Response(pixel).body};
        }} as unknown as R2Bucket;
        let id = '';
        const submitReview = () => createProductReview(f.db, {userId: f.buyerId, productId: f.productId,
          orderItemId: f.orderItemId, rating: 4, title: 'The first title', body: 'My first words.', now: Date.now(),
          requestId: crypto.randomUUID(), photos: ['left', 'right'].map((name, sortOrder) =>
            ({id: name, objectKey: 'private/review-photos/' + name, mimeType: 'image/png', sizeBytes: pixel.length, sortOrder}))});
        const moderate = (action: 'publish' | 'hide') => moderateProductReview(f.db, {actorId: 'reviewer', reviewId: id,
          requestId: crypto.randomUUID(), action, now: Date.now(), note: 'Review the synthetic public photos.'});
        const errors: string[] = [];
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', async route => {
          const incoming = route.request(), url = new URL(incoming.url());
          if (url.origin !== origin) return route.abort();
          const path = url.pathname;
          try {
            if (path === '/fixture.js') return route.fulfill({contentType: 'text/javascript', body: bundle.outputFiles[0].text});
            if (path === '/styles.css') return route.fulfill({contentType: 'text/css', body: css});
            if (path === '/api/admin/control-centre') {
              assert.equal(incoming.headers()['x-hastabazaar-actor'], 'reviewer');
              await saveControl(f.db, 'reviewer', incoming.postDataJSON());
              return route.fulfill({json: await controlPanel(f.db)});
            }
            if (path.startsWith('/api/review-photos/')) {
              const response = await photos.GET(new Request(url), {params: Promise.resolve({id: path.split('/').at(-1)!})});
              return route.fulfill({status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer())});
            }
            if (path.startsWith('/api/')) {
              const request = new Request(url, {method: incoming.method(), headers: await incoming.allHeaders(), body: incoming.postData()});
              const response = await (path.endsWith('/edit') ? decisions : actions).POST(request, {params: Promise.resolve({id: path.split('/').at(-2)!})});
              if (!response.ok) errors.push(await response.clone().text());
              return route.fulfill({status: response.status, headers: Object.fromEntries(response.headers), body: await response.text()});
            }
            if (!incoming.isNavigationRequest()) return route.fulfill({status: 204});
            const actor = state.actor = path === '/buyer' || path === '/orders' ? f.buyerId : path === '/shop' ? voter : 'reviewer';
            const info = path === '/settings' ? {panel: await controlPanel(f.db)} :
              path === '/orders' ? {order: f.orderId, show: (await reviewReminders(f.db, actor)).has(f.orderId)} :
              path === '/buyer' ? {item: f.orderItemId, ...(await ownReviewTools(f.db, f.orderId, actor)).get(f.orderItemId)} :
              path === '/staff' ? {draft: (await pendingReviewEdits(f.db, [id])).get(id)} :
              {vote: (await helpfulStates(f.db, [id], voter)).get(id), enabled: await showControl(f.db, 'reviewHelpful'),
                gallery: await reviewGallery(f.db, f.productId)};
            return route.fulfill({contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
              '<link rel="stylesheet" href="/styles.css"><main class="mx-auto max-w-4xl p-4"></main>' +
              '<script>window.fixture=' + JSON.stringify({...info, actor, id}).replaceAll('<', '\\u003c') + '</script><script src="/fixture.js"></script>'});
          } catch (error) {
            errors.push(String(error));
            return route.fulfill({status: 500, json: {error: 'Fixture stopped'}});
          }
        });
        const button = (name: string) => page.getByRole('button', {name, exact: true});
        const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        await page.goto(origin + '/orders');
        await button('Hide for this order').waitFor();
        await fits();
        if (width === 360) {
          await button('Hide for this order').click();
          await page.getByText(/Reminder hidden for this order/).waitFor();
          assert.equal((await reviewReminders(f.db, f.buyerId, Date.now() + 15 * 86400000)).size, 0);
        } else {
          await button('Remind me in 7 days').click();
          await page.getByText(/Reminder paused for seven days/).waitFor();
        }
        await page.reload();
        await page.getByText('My orders').waitFor();
        id = await submitReview();
        await moderate('publish');
        await page.goto(origin + '/shop');
        await button('Open buyer photo 1').click();
        await button('Next photo').click();
        await page.getByText('Buyer photo 2 of 2').waitFor();
        await fits();
        await page.keyboard.press('Escape');
        await button('Helpful').click();
        await page.getByText('1 person found this helpful').waitFor();
        await page.goto(origin + '/settings');
        await button('Manage Helpful reviews').click();
        await page.getByLabel('Availability').selectOption('paused');
        await page.getByLabel('Reason for change').fill('Pause new votes in this isolated test.');
        await button('Preview change').click();
        await fits();
        await button('Confirm change').click();
        await page.getByText('Helpful reviews saved.', {exact: false}).waitFor();
        await page.goto(origin + '/shop');
        await button('Undo helpful vote').click();
        await button('Undo helpful vote').waitFor({state: 'detached'});
        assert.equal(await button('Helpful').count(), 0);
        assert.equal((await helpfulStates(f.db, [id], voter)).get(id)?.count, 0);
        await page.goto(origin + '/buyer');
        await page.getByText('Rate service and delivery privately').click();
        assert.equal(await page.getByLabel('Shop service').inputValue(), '');
        await page.getByRole('combobox', {name: 'Delivery'}).selectOption('2');
        await button('Send private scores').click();
        await page.getByText(/Private feedback saved/).waitFor();
        await page.getByText('Edit review wording').click();
        await page.getByLabel('Change stars (optional)').selectOption('2');
        await page.getByLabel('Review (optional)').fill('These words are clearer.');
        await fits();
        await button('Send changes for review').click();
        await page.getByText(/Staff are checking/).waitFor();
        await page.getByText(/Your published review · 4 out of 5/).waitFor();
        await page.goto(origin + '/staff');
        await page.getByText(/New rating · 2 out of 5/).waitFor();
        await page.getByText('These words are clearer.').waitFor();
        await page.getByLabel('Reason for this decision').fill('This describes the delivered product.');
        await fits();
        await button('Publish changes').click();
        await page.getByText(/Changes published/).waitFor().catch(error => {assert.deepEqual(errors, []); throw error;});
        await page.goto(origin + '/buyer');
        await page.getByText('Staff approved your changes.').waitFor();
        await page.getByText(/Your published review · 2 out of 5/).waitFor();
        await page.getByRole('paragraph').filter({hasText: 'These words are clearer.'}).waitFor();
        await fits();
        state.actor = voter;
        onRead = () => moderate('hide');
        assert.equal((await photos.GET(new Request(origin + '/api/review-photos/left'), {params: Promise.resolve({id: 'left'})})).status, 404);
        assert.deepEqual(errors, []);
      } finally { await page.close(); f.dispose(); }
    }
  } finally { await browser.close(); }
});
