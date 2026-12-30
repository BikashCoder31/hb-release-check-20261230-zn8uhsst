import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import {
  origin,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { custodyFixture } from './helpers/parcel-custody-fixture';
import { controlPanel } from '../lib/control-centre/management';

void test(
  'Super Admin creates bins, enables one shop, stores and moves its parcel and can still release while paused on phone and desktop',
  { timeout: 120000 },
  async () => {
    const api = await import('../app/api/admin/orders/custody/route');
    const control = await import('../app/api/admin/control-centre/route');
    const bundle = await build({
      stdin: {
        sourcefile: 'parcel-storage.tsx',
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {ParcelStorage} from './components/admin/parcel-storage';
   import {ControlCentre} from './components/admin/control-centre';
   const data=window.fixtureData;
   createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:<ParcelStorage actorId="owner" data={data}/>);
 `,
      },
      platform: 'browser',
      format: 'esm',
      bundle: true,
      write: false,
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'mock',
          setup(b) {
            stubFixtureLink(b);
            b.onResolve({ filter: /^next\/navigation$/ }, () => ({
              path: 'navigation',
              namespace: 'mock',
            }));
            b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
              contents:
                'export function useRouter(){return {refresh(){location.reload()}}}',
            }));
          },
        },
      ],
    });
    const styles = (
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
        const f = await custodyFixture();
        state.actor = 'owner';
        state.db = f.database;
        const page = await browser.newPage({
          viewport: { width, height: 850 },
        });
        try {
          const errors: string[] = [];
          page.on('pageerror', (err) => errors.push(err.message));
          page.setDefaultTimeout(11000);
          await page.route('**/*', async (route) => {
            try {
              const req = route.request(),
                url = new URL(req.url());
              if (url.origin !== origin) return route.abort();
              if (req.isNavigationRequest()) {
                const data =
                  url.pathname === '/admin'
                    ? { actor: 'owner', initial: await controlPanel(f.db) }
                    : await f.read();
                return route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <link rel="stylesheet" href="/style.css"><main class="mx-auto max-w-4xl p-4"></main>
            <script>window.fixtureData=${JSON.stringify(data)}</script><script type="module" src="/entry.js"></script>`,
                });
              }
              if (url.pathname === '/entry.js')
                return route.fulfill({
                  contentType: 'text/javascript',
                  body: bundle.outputFiles[0].text,
                });
              if (url.pathname === '/style.css')
                return route.fulfill({ contentType: 'text/css', body: styles });
              if (
                url.pathname === '/api/admin/orders/custody' ||
                url.pathname === '/api/admin/control-centre'
              ) {
                assert.equal(req.headers()['x-hastabazaar-actor'], 'owner');
                const body = post(url.pathname, req.postDataJSON(), 'owner');
                const res = url.pathname.endsWith('/custody')
                  ? await api.POST(body)
                  : await control.POST(body);
                if (!res.ok) errors.push(await res.clone().text());
                return route.fulfill({
                  status: res.status,
                  contentType: 'application/json',
                  body: await res.text(),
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
          await page.goto(origin + '/storage');
          await page.getByText(/New storage and moves are off/).waitFor();
          for (const [site, bin] of [
            ['North room', 'A1'],
            ['South room', 'B7'],
          ]) {
            await button('Add bin').click();
            await page.getByLabel('Site name').fill(site);
            await page.getByLabel('Bin name').fill(bin);
            await page.getByLabel('I checked this location.').check();
            await fit();
            await button('Save bin').click();
            await page
              .locator('#locations')
              .getByRole('heading', { name: site + ' · ' + bin })
              .waitFor();
          }
          await page.goto(origin + '/admin');
          await button('Manage Parcel storage').click();
          await page.getByLabel('Availability').selectOption('selected');
          await page.getByRole('checkbox', { name: /Shop a/ }).check();
          await page
            .getByLabel('Reason for change')
            .fill('Keep only this shop’s ready parcels in storage.');
          await button('Preview change').click();
          await button('Confirm change').click();
          await page
            .getByText('Parcel storage saved.', { exact: false })
            .waitFor();
          await page.goto(origin + '/storage');
          for (const [start, finish, site, number] of [
            ['Check in', 'Store parcel', 'North room · A1', 'IN-TEST'],
            ['Move', 'Move parcel', 'South room · B7', 'MOVE-TEST'],
          ]) {
            await button(start).click();
            await page
              .getByLabel('Destination bin')
              .selectOption({ label: site });
            await page.getByLabel('Paper receipt number').fill(number);
            await page
              .getByLabel('I checked the sealed parcel, receipt and bin.')
              .check();
            await fit();
            await button(finish).click();
            await page
              .locator('#stored')
              .getByText(site, { exact: true })
              .waitFor();
          }
          await f.setup(false);
          await page.reload();
          await page.getByText(/New storage and moves are off/).waitFor();
          assert.equal(await button('Move').count(), 0);
          await button('Release').click();
          await page.getByLabel('Paper receipt number').fill('OUT-TEST');
          await page.getByLabel(/I checked the parcel out/).check();
          await fit();
          await button('Release parcel').click();
          await page.getByText('No parcels in storage.').waitFor();
          await page.getByLabel('Find a parcel or receipt').fill('OUT-TEST');
          await button('View receipt').click();
          await fit();
          await page.emulateMedia({ media: 'print' });
          const printed = await page.locator('body').innerText();
          assert.match(printed, /OUT-TEST/);
          assert.doesNotMatch(
            printed,
            /MOVE-TEST|IN-TEST|super admin|buyer|phone|address|Shop b/i,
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
