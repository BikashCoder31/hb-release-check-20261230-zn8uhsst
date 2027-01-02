import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { PDFDocument } from 'pdf-lib';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import {
  origin,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { readControl } from '../lib/control-centre/access';
import { sellerPackingSlip } from '../lib/orders/packing-slip';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { readPackingChanges } from '../lib/orders/packing-change';

// Render real controls against the actual POST handlers and an in-memory order.
// The browser has no access to local staging, an external server or a courier.
void test(
  'shop, buyer and Super Admin review packing and print the current slip on phone and desktop',
  { timeout: 120000 },
  async () => {
    const api = await import('../app/orders/[orderNumber]/packing/route');
    const slipApi = await import(
      '../app/api/seller/orders/[id]/packing-slip/route'
    );
    const settings = await import('../app/api/admin/control-centre/route');
    const bundle = await build({
      stdin: {
        sourcefile: 'packing.tsx',
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {SellerPackingSlip} from './components/seller/packing-slip';
    import {PackingChange} from './components/commerce/packing-change';
    import {ControlCentre} from './components/admin/control-centre';
    const data=window.fixtureData;
    createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:<>
      <h1>Order {data.orderNumber}</h1>
      <p>Private dashboard amount 12,345</p>
      {data.canPrint?<SellerPackingSlip actorId={data.actorId} orderId={data.orderId}/>:null}
      {data.views.map(view=><div key={view.sellerId} className="min-w-0 rounded-xl border p-4">
        <PackingChange orderNumber={data.orderNumber} view={view} actorId={data.actorId} audience={data.role}/>
      </div>)}
    </>);
  `,
      },
      bundle: true,
      platform: 'browser',
      format: 'esm',
      write: false,
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'fixture',
          setup(b) {
            stubFixtureLink(b);
            b.onResolve({ filter: /^next\/navigation$/ }, () => ({
              path: 'navigation',
              namespace: 'fixture',
            }));
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents:
                'export function useRouter(){return {refresh(){location.reload()}}}',
            }));
          },
        },
      ],
    });
    const css = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const runtime = (await import(
      process.env.PLAYWRIGHT_MODULE || 'playwright'
    )) as typeof import('playwright');
    const browser = await runtime.chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
    });
    try {
      for (const width of [320, 1366]) {
        const f = await commerceOrderFixture(true);
        state.db = f.database;
        const page = await browser.newPage({
          viewport: { width, height: 840 },
        });
        try {
          page.setDefaultTimeout(10000);
          const errors: string[] = [];
          page.on('pageerror', (e) => errors.push(e.message));
          const orderNumber = f.placed.orderNumber;
          const path = '/orders/' + orderNumber + '/packing';
          await page.route('**/*', async (route) => {
            try {
              const request = route.request(),
                url = new URL(request.url());
              if (url.origin !== origin) return route.abort();
              if (request.isNavigationRequest()) {
                const seller = url.pathname === '/seller';
                const actorId = seller ? 'user-a' : 'checkout-buyer';
                const identity = { id: actorId, authSubject: actorId };
                const data =
                  url.pathname === '/admin'
                    ? {
                        actor: 'owner',
                        initial: await controlPanel(f.database),
                      }
                    : {
                        actorId,
                        orderId: f.orderId,
                        canPrint:
                          seller &&
                          Boolean(
                            await sellerPackingSlip(f.database, f.orderId, {
                              userId: actorId,
                              authSubject: actorId,
                              sellerId: 'seller-a',
                            }),
                          ),
                        orderNumber,
                        role: seller ? 'seller' : 'customer',
                        views: [
                          ...(
                            await readPackingChanges(
                              f.database,
                              orderNumber,
                              seller
                                ? { role: 'seller', ...identity }
                                : {
                                    role: 'customer',
                                    customer: identity,
                                    receiptTokenHash: null,
                                  },
                            )
                          ).values(),
                        ],
                      };
                return route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <link rel="stylesheet" href="/style.css"><main class="mx-auto max-w-3xl p-4"></main>
            <script>window.fixtureData=${JSON.stringify(data)}</script><script type="module" src="/entry.js"></script>`,
                });
              }
              if (url.pathname === '/entry.js')
                return route.fulfill({
                  contentType: 'text/javascript',
                  body: bundle.outputFiles[0].text,
                });
              if (url.pathname === '/style.css')
                return route.fulfill({ contentType: 'text/css', body: css });
              if (
                url.pathname ===
                '/api/seller/orders/' + f.orderId + '/packing-slip'
              ) {
                state.actor = 'user-a';
                const response = await slipApi.GET(
                  new Request(url, { headers: request.headers() }),
                  { params: Promise.resolve({ id: f.orderId }) },
                );
                return route.fulfill({
                  status: response.status,
                  contentType: 'application/json',
                  body: await response.text(),
                });
              }
              if (
                url.pathname === path ||
                url.pathname === '/api/admin/control-centre'
              ) {
                state.actor =
                  page.url() === origin + '/admin'
                    ? 'owner'
                    : page.url() === origin + '/seller'
                      ? 'user-a'
                      : 'checkout-buyer';
                assert.equal(
                  request.headers()['x-hastabazaar-actor'],
                  state.actor,
                );
                const input = post(
                  url.pathname,
                  request.postDataJSON(),
                  state.actor,
                );
                const response =
                  url.pathname === path
                    ? await api.POST(input, {
                        params: Promise.resolve({ orderNumber }),
                      })
                    : await settings.POST(input);
                if (response.status !== 200)
                  errors.push(await response.clone().text());
                return route.fulfill({
                  status: response.status,
                  contentType: 'application/json',
                  body: await response.text(),
                });
              }
              return route.fulfill({ status: 204 });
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
            );
          const button = (name: string) =>
            page.getByRole('button', { name, exact: true });
          const ask = page.getByText('Ask to change the packing', {
            exact: true,
          });
          for (const feature of [
            'Packing change requests',
            'Print packing slips',
          ]) {
            await page.goto(origin + '/admin');
            await button('Manage ' + feature).click();
            if (feature === 'Packing change requests')
              await page.getByLabel('Hours to reply').fill('1');
            await page.getByLabel('Availability').selectOption('selected');
            await page.getByRole('checkbox', { name: /Shop a/ }).check();
            await page
              .getByLabel('Reason for change')
              .fill('Try the packing option in one shop.');
            await button('Preview change').click();
            await button('Confirm change').click();
            await page
              .getByText(feature + ' saved.', { exact: false })
              .waitFor();
          }
          assert.equal(
            (await readControl(f.database, 'packingSlips', 'seller-b')).enabled,
            false,
          );
          await page.goto(origin + '/customer');
          await ask.click();
          await page.getByText(/have 1 hour to agree/).waitFor();
          assert.equal(await ask.count(), 1);
          assert.equal(await button('Send packing request').isDisabled(), true);
          await page
            .getByLabel('How should the shop pack it?')
            .selectOption('paper');
          await fit();
          await button('Send packing request').click();
          await page.getByText(/while the shop checks this request/).waitFor();
          const request = (await readPackingChanges(f.database, orderNumber, {
            role: 'customer',
            customer: { id: 'checkout-buyer', authSubject: 'checkout-buyer' },
            receiptTokenHash: null,
          })).get('seller-a')!.previous!;
          assert.equal(request.expiresAt! - request.at, 3600000);
          await page.goto(origin + '/seller');
          await button('Agree to pack this way').waitFor();
          assert.equal(await button('View packing slip').count(), 0);
          await fit();
          await button('Agree to pack this way').click();
          await page.getByText(/until the customer confirms/).waitFor();
          await page.goto(origin + '/customer');
          await button('Confirm new packing').waitFor();
          await fit();
          await button('Confirm new packing').click();
          await page.getByText(/agreed to this packing/).waitFor();
          await fit();
          await page.goto(origin + '/seller');
          await page.evaluate(() => {
            window.print = () => {
              document.documentElement.dataset.printed = 'yes';
            };
          });
          await button('View packing slip').click();
          await page.getByRole('heading', { name: 'Packing slip' }).waitFor();
          await fit();
          assert.equal(await page.getByLabel('Paper size').inputValue(), 'A4');
          const size = width === 320 ? 'A5' : 'A4';
          await page.getByLabel('Paper size').selectOption(size);
          await button('Print or save as PDF').click();
          await page.waitForFunction(
            () => document.documentElement.dataset.printed === 'yes',
          );
          await page.emulateMedia({ media: 'print' });
          const paperText = await page.locator('body').innerText();
          assert.match(paperText, /Customer request · Use paper/);
          assert.match(paperText, /Craft A/);
          assert.doesNotMatch(paperText, /\p{Script=Devanagari}/u);
          assert.doesNotMatch(
            paperText,
            /Craft B|Private dashboard|12,345|Print or save|Waiting for/,
          );
          const pdf = await PDFDocument.load(
            await page.pdf({ preferCSSPageSize: true }),
          );
          assert.equal(pdf.getPageCount(), 1);
          assert.ok(
            Math.abs(pdf.getPage(0).getWidth() - (size === 'A5' ? 420 : 595)) <
              3,
          );
          await page.emulateMedia({ media: 'screen' });
          await page.evaluate(() => {
            delete document.documentElement.dataset.printed;
          });
          await page.goto(origin + '/admin');
          await button('Manage Print packing slips').click();
          assert.equal(await page.getByLabel('Print headings').count(), 0);
          await page
            .getByRole('combobox', { name: 'Paper', exact: true })
            .selectOption('thermal');
          await page.getByLabel('Copies').fill('2');
          await page.getByLabel(/blank gift card/).check();
          await page.getByLabel(/pickup record to fill/).check();
          await page
            .getByLabel('Reason for change')
            .fill('Test both paper forms.');
          await button('Preview change').click();
          await fit();
          await button('Confirm change').click();
          await page
            .getByText('Print packing slips saved.', { exact: false })
            .waitFor();
          await page.goto(origin + '/seller');
          await page.evaluate(() => {
            window.print = () => {
              document.documentElement.dataset.printed = 'yes';
            };
          });
          await button('View packing slip').click();
          await page.getByRole('heading', { name: 'Packing slip' }).waitFor();
          assert.equal(
            await page.getByLabel('Paper size').inputValue(),
            'thermal',
          );
          await page.getByLabel('What to print').selectOption('handover');
          await page
            .getByRole('heading', { name: /Pickup record/ })
            .waitFor();
          await fit();
          await page.getByLabel('What to print').selectOption('gift');
          await button('Print or save as PDF').click();
          await page.waitForFunction(
            () => document.documentElement.dataset.printed === 'yes',
          );
          await page.emulateMedia({ media: 'print' });
          const cardText = await page.locator('body').innerText();
          assert.match(cardText, /A gift for you/);
          assert.doesNotMatch(cardText, /\p{Script=Devanagari}/u);
          assert.doesNotMatch(cardText, /Craft|Private dashboard|12,345|SKU/);
          assert.ok(!cardText.includes(f.placed.orderNumber));
          const cards = await PDFDocument.load(
            await page.pdf({ preferCSSPageSize: true }),
          );
          assert.equal(cards.getPageCount(), 2);
          assert.ok(Math.abs(cards.getPage(0).getWidth() - 283) < 3);
          await page.emulateMedia({ media: 'screen' });
          await page.evaluate(() => {
            delete document.documentElement.dataset.printed;
          });
          await saveControl(f.database, 'owner', {
            key: 'packingSlips',
            revision: (await readControl(f.database, 'packingSlips')).setting
              .revision,
            currentStart: null,
            starts: null,
            reason: 'Pause after preview.',
            rule: { mode: 'off', shops: [], checks: [] },
          });
          await button('Print or save as PDF').click();
          await page
            .getByRole('alert')
            .filter({ hasText: /slip is unavailable/ })
            .waitFor();
          assert.equal(
            await page.evaluate(() => document.documentElement.dataset.printed),
            undefined,
          );
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
          state.db = null;
          await f.dispose();
        }
      }
    } finally {
      await browser.close();
    }
  },
);
