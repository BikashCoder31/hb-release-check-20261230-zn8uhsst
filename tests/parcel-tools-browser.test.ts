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
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { packingBatchFixture } from './helpers/parcel-tools-fixture';
import { parcelToolsAccess } from '../lib/orders/parcel-tools';
import { controlPanel, saveControl } from '../lib/control-centre/management';

void test(
  'Super Admin sets a batch limit, the shop prints private labels and checks a real QR image or typed code on phone and desktop',
  { timeout: 120000 },
  async () => {
    const api = await import('../app/api/seller/orders/parcels/route');
    const admin = await import('../app/api/admin/control-centre/route');
    const bundle = await build({
      stdin: {
        sourcefile: 'parcels.tsx',
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ParcelTools } from './components/seller/parcel-tools';
      import { ControlCentre } from './components/admin/control-centre';
      const props=window.fixtureData;
      window.print=()=>{document.documentElement.dataset.printed='yes'};
      createRoot(document.querySelector('main')).render(props.initial?<ControlCentre {...props}/>:<>
        <p>Private account amount 9,999</p><ParcelTools {...props}/>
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
        const f = await packingBatchFixture();
        state.db = f.database;
        const page = await browser.newPage({
          viewport: { width, height: 840 },
        });
        try {
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.message));
          page.setDefaultTimeout(10000);
          await page.route('**/*', async (route) => {
            try {
              const req = route.request(),
                url = new URL(req.url());
              if (url.origin !== origin) return route.abort();
              if (req.isNavigationRequest()) {
                const data =
                  url.pathname === '/admin'
                    ? {
                        actor: 'owner',
                        initial: await controlPanel(f.database),
                      }
                    : {
                        actorId: 'user-a',
                        orders: f.choices,
                        ...(await parcelToolsAccess(f.database, 'seller-a')),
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
                url.pathname === '/api/seller/orders/parcels' ||
                url.pathname === '/api/admin/control-centre'
              ) {
                state.actor =
                  page.url() === origin + '/admin' ? 'owner' : 'user-a';
                assert.equal(req.headers()['x-hastabazaar-actor'], state.actor);
                assert.equal(req.headers()['content-type'], 'application/json');
                const input = post(
                  url.pathname,
                  req.postDataJSON(),
                  state.actor,
                );
                const reply =
                  state.actor === 'owner'
                    ? await admin.POST(input)
                    : await api.POST(input);
                return route.fulfill({
                  status: reply.status,
                  contentType: 'application/json',
                  body: await reply.text(),
                });
              }
              return route.fulfill({ status: 204 });
            } catch (error) {
              errors.push(String(error));
              return route.fulfill({ status: 500 });
            }
          });
          const button = (name: string) =>
            page.getByRole('button', { name, exact: true });
          const fit = async () =>
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            );
          await page.goto(origin + '/admin');
          await button('Manage Start several orders').click();
          await page.getByLabel('Availability').selectOption('selected');
          await page.getByRole('checkbox', { name: /Shop a/ }).check();
          await page.getByLabel('Most orders to start at once').fill('2');
          await page
            .getByLabel('Reason for change')
            .fill('Use pairs of orders for this shop.');
          await button('Preview change').click();
          await fit();
          await button('Confirm change').click();
          await page
            .getByText('Start several orders saved.', { exact: false })
            .waitFor();
          assert.equal(
            (await parcelToolsAccess(f.database, 'seller-b')).prepareMax,
            0,
          );
          await page.goto(origin + '/seller');
          await button('Start several orders').click();
          await page.getByRole('checkbox').first().check();
          await page.getByRole('checkbox').last().check();
          await button('Preview orders').click();
          await page.getByText('2 ready to start · 0 blocked').waitFor();
          await fit();
          await button('Start preparation for 2 orders').click();
          await page
            .getByText('Preparation started for 2 orders.', { exact: false })
            .waitFor();
          await fit();
          assert.equal(
            f.sqlite
              .prepare(
                "SELECT COUNT(*) n FROM order_items WHERE seller_id='seller-a' AND fulfillment_status='packing'",
              )
              .get()!.n,
            2,
          );
          await page.goto(origin + '/admin');
          await button('Manage Print several parcels').click();
          await page.getByLabel('Availability').selectOption('selected');
          await page.getByRole('checkbox', { name: /Shop a/ }).check();
          await page.getByLabel('Most parcels to print at once').fill('2');
          await page
            .getByLabel('Reason for change')
            .fill('Print no more than two labels at a time.');
          await button('Preview change').click();
          await fit();
          await button('Confirm change').click();
          await page
            .getByText('Print several parcels saved.', { exact: false })
            .waitFor();
          assert.equal(
            (await parcelToolsAccess(f.database, 'seller-b')).max,
            1,
          );
          await page.goto(origin + '/seller');
          await page.getByText('0 of 2 selected').waitFor();
          await page.getByRole('checkbox').first().check();
          await page.getByRole('checkbox').last().check();
          await button('Preview labels').click();
          await page.getByText('2 ready to print · 0 blocked').waitFor();
          await fit();
          const qr = await page
            .locator('main [data-parcel-qr]')
            .first()
            .screenshot();
          const code = await page
            .locator('main [data-parcel-code]')
            .first()
            .innerText();
          assert.equal(
            await page.locator('main [data-parcel-barcode]').count(),
            2,
          );
          await page
            .getByLabel('Paper size')
            .selectOption(width === 320 ? 'thermal' : 'A5');
          await button('Print or save as PDF').click();
          await page.waitForFunction(
            () => document.documentElement.dataset.printed === 'yes',
          );
          await page.emulateMedia({ media: 'print' });
          const text = await page.locator('body').innerText();
          assert.ok(text.includes(code));
          assert.doesNotMatch(
            text,
            /Private account|9,999|Craft A|Craft B|SKU-|buyer|Preview labels/i,
          );
          assert.ok(!text.includes(f.placed.orderNumber));
          const pdf = await PDFDocument.load(
            await page.pdf({ preferCSSPageSize: true }),
          );
          assert.equal(pdf.getPageCount(), 2);
          assert.ok(
            Math.abs(pdf.getPage(0).getWidth() - (width === 320 ? 283 : 420)) <
              3,
          );
          await page.emulateMedia({ media: 'screen' });
          await button('Check a parcel').click();
          await page.locator('input[type=file]').setInputFiles({
            name: 'parcel.png',
            mimeType: 'image/png',
            buffer: qr,
          });
          await button('I checked this parcel').waitFor();
          await fit();
          await button('I checked this parcel').click();
          await page.getByText('Parcel checked at this step.').waitFor();
          await button('Check another parcel').click();
          await page.getByLabel('Parcel code').fill(code);
          await page.getByLabel('Parcel code').press('Enter');
          await page.getByText('Parcel checked at this step.').waitFor();
          await fit();
          await button('Packing slips').click();
          await button('Preview slips').click();
          await page.getByText('2 ready to print · 0 blocked').waitFor();
          await page.evaluate(() => {
            delete document.documentElement.dataset.printed;
          });
          await saveControl(f.database, 'owner', {
            key: 'packingSlips',
            revision: null,
            currentStart: null,
            starts: null,
            reason: 'Close printing after preview.',
            rule: { mode: 'off', shops: [], checks: [] },
          });
          await button('Print or save as PDF').click();
          await page.getByRole('alert').waitFor();
          assert.equal(
            await page.evaluate(() => document.documentElement.dataset.printed),
            undefined,
          );
          assert.deepEqual(errors, []);
        } finally {
          state.db = null;
          await page.close();
          await f.dispose();
        }
      }
    } finally {
      await browser.close();
    }
  },
);
