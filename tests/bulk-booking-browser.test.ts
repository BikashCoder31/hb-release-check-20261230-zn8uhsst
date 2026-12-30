import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import tailwind from '@tailwindcss/postcss';
import postcss from 'postcss';
import {
  origin,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { custodyFixture } from './helpers/parcel-custody-fixture';
import {
  stubFixtureImage,
  stubFixtureLink,
} from './helpers/browser-fixture-link';
import { controlPanel } from '../lib/control-centre/management';
import { readDispatchParcels } from '../app/admin/orders/dispatch/read-dispatch';
import { pickupOptions } from '../app/admin/orders/dispatch/pickup-window';

void test(
  'Super Admin limits bulk pickups and staff review both shops before booking at phone and desktop widths',
  { timeout: 120000 },
  async (t) => {
    const { chromium } = await import('playwright');
    const control = await import('../app/api/admin/control-centre/route');
    const booking = await import('../app/admin/orders/dispatch/booking/route');
    const details = await import('../app/admin/orders/dispatch/details/route');
    const bundle = await build({
      stdin: {
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ControlCentre} from './components/admin/control-centre';
      import {DispatchWorkspace} from './components/admin/dispatch-workspace';
      const data=window.fixture;
      createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:<DispatchWorkspace {...data}/>);
   `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'esm',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'isolated-ui',
          setup(b) {
            stubFixtureLink(b);
            stubFixtureImage(b);
            b.onResolve({ filter: /^next\/navigation$/ }, () => ({
              path: 'navigation',
              namespace: 'mock',
            }));
            b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
              contents:
                'export const useRouter=()=>({refresh(){location.reload()}});',
            }));
          },
        },
      ],
    });
    const styles = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none); @source '../components/admin';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH,
    });
    t.after(() => browser.close());
    for (const width of [360, 1366]) {
      const f = await custodyFixture();
      const page = await browser.newPage({ viewport: { width, height: 840 } });
      try {
        state.db = f.db;
        const errors: string[] = [];
        let booked = 0;
        page.on('pageerror', (error) => errors.push(error.message));
        page.setDefaultTimeout(10000);
        await page.route('**/*', async (route) => {
          const req = route.request(),
            url = new URL(req.url());
          if (url.origin !== origin) return route.abort();
          try {
            const path = url.pathname;
            if (req.isNavigationRequest()) {
              const panel = await controlPanel(f.db);
              const data =
                path === '/admin/control-centre'
                  ? { initial: panel, actor: state.actor }
                  : {
                      parcels: await readDispatchParcels(f.db),
                      bulkRule: panel.settings.bulkBooking.rule,
                      actorId: state.actor,
                      options: pickupOptions(Date.now()),
                      partners: null,
                      canManagePartners: state.actor === 'owner',
                    };
              return route.fulfill({
                contentType: 'text/html',
                body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><main class="mx-auto max-w-6xl p-4"></main><script>window.fixture=${JSON.stringify(data)}</script><script type="module" src="/entry.js"></script>`,
              });
            }
            if (path === '/entry.js')
              return route.fulfill({
                contentType: 'text/javascript',
                body: bundle.outputFiles[0].text,
              });
            if (path === '/style.css')
              return route.fulfill({ contentType: 'text/css', body: styles });
            if (path === '/api/forms/staff.parcel-control')
              return route.fulfill({
                json: {
                  config: {
                    formId: 'staff.parcel-control',
                    fields: [],
                    publishedAt: 1,
                    version: 1,
                  },
                },
              });
            if (req.method() !== 'POST') return route.fulfill({ status: 204 });
            const body = req.postDataJSON();
            assert.equal(req.headers()['x-hastabazaar-actor'], state.actor);
            const request = post(path, body, state.actor);
            if (path.endsWith('/booking')) {
              assert.equal(body.batch.length, 2);
              booked++;
            }
            const response = await (
              path.endsWith('/booking')
                ? booking
                : path.endsWith('/details')
                  ? details
                  : control
            ).POST(request);
            if (!response.ok) errors.push(await response.clone().text());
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
        const button = (name: string) =>
          page.getByRole('button', { name, exact: true });
        const fit = async () =>
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          );
        const limit = async (onlyAdmin: boolean) => {
          state.actor = 'owner';
          await page.goto(origin + '/admin/control-centre');
          await button('Manage Book several pickups').click();
          await page.getByLabel('Most pickups to book at once').fill('2');
          await page
            .getByLabel('Only Super Admin can book several pickups')
            .setChecked(onlyAdmin);
          await page
            .getByLabel('Reason for change')
            .fill('Check the approved booking team and size.');
          await button('Preview change').click();
          await fit();
          await button('Confirm change').click();
          await page.getByText(/Book several pickups saved/).waitFor();
          await button('Preview').click();
          const role = page.getByLabel('Preview as');
          const choice = page
            .getByRole('article')
            .filter({
              has: page.getByRole('heading', {
                name: 'Book several pickups',
                exact: true,
              }),
            });
          await role.selectOption('Staff');
          await choice
            .getByText(onlyAdmin ? 'Unavailable' : 'Allowed', { exact: true })
            .waitFor();
          if (onlyAdmin)
            await choice
              .getByText(/Only Super Admin can book several pickups/)
              .waitFor();
          await fit();
          await role.selectOption('Super Admin');
          await choice.getByText('Allowed', { exact: true }).waitFor();
          await fit();
          state.actor = 'staff';
          await page.goto(origin + '/admin/orders/dispatch');
          await button('Select all').click();
          await page.getByText('Check 2 pickups').waitFor();
          await fit();
        };
        await limit(true);
        assert.equal(await button('Book pickup for 2 parcels').count(), 0);
        await page.getByText(/Untick blocked parcels/).waitFor();
        assert.equal(booked, 0);
        await limit(false);
        await page
          .getByLabel(/Courier’s booking or tracking number/)
          .fill('BATCH-CHECK');
        await fit();
        await button('Book pickup for 2 parcels').click();
        await page
          .getByRole('button', { name: /Booked, waiting for courier 2/ })
          .waitFor();
        await fit();
        assert.equal(booked, 2);
        assert.deepEqual(
          (await readDispatchParcels(f.db)).map((row) => row.trackingNumber),
          ['BATCH-CHECK', 'BATCH-CHECK'],
        );
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
        state.db = null;
        await f.dispose();
      }
    }
  },
);
