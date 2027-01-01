import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import {
  proofFixture,
  previewOrigin as origin,
} from './helpers/proof-maintenance-fixture';
import { canPractise } from '../lib/staging/service-checks';
import { requireDatabase } from '../lib/db/d1';

void test(
  'One Super Admin can request and confirm a protected copy, recover and pause on phone and desktop',
  { timeout: 120000 },
  async () => {
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ProofMaintenance} from './components/admin/proof-maintenance';
    createRoot(document.querySelector('main')).render(<ProofMaintenance {...window.fixture}/>);`,
      },
      write: false,
      bundle: true,
      platform: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'fixture', setup: stubFixtureLink }],
    });
    const css = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components/admin/proof-maintenance.tsx';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
    });
    try {
      for (const width of [320, 1366]) {
        const f = await proofFixture(true);
        const page = await browser.newPage({
          viewport: { width, height: 860 },
          serviceWorkers: 'block',
        });
        try {
          let actor: 'person' | 'owner' = 'person';
          const errors: string[] = [];
          page.on('pageerror', (error) => errors.push(error.name));
          page.setDefaultTimeout(8000);
          await page.route('**/*', async (route) => {
            const req = route.request(),
              url = new URL(req.url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === '/bundle.js')
              return route.fulfill({
                contentType: 'text/javascript',
                body: bundle.outputFiles[0].text,
              });
            if (url.pathname === '/style.css')
              return route.fulfill({ contentType: 'text/css', body: css });
            if (url.pathname === '/api/admin/proof-maintenance') {
              assert.equal(req.headers()['x-hastabazaar-actor'], actor);
              const res =
                req.method() === 'GET'
                  ? await f.practice(actor, req.url())
                  : await f.submit(actor, req.postDataJSON());
              if (!res.ok) errors.push(String(res.status));
              return route.fulfill({
                status: res.status,
                contentType: 'application/json',
                body: await res.text(),
              });
            }
            if (!req.isNavigationRequest())
              return route.fulfill({ status: 204 });
            const props = JSON.stringify({
              actor,
              info: await f.info(actor),
              localPractice: canPractise(
                requireDatabase(f.bindings),
                f.bindings,
              ),
            });
            assert.ok(
              !props.includes(f.password) &&
                !props.includes(f.first.key) &&
                !props.includes(f.original),
            );
            return route.fulfill({
              contentType: 'text/html',
              body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><main class="p-4"></main><script>window.fixture=${props}</script><script src="/bundle.js"></script></body></html>`,
            });
          });
          const button = (name: string) =>
            page.getByRole('button', { name, exact: true });
          const fit = async () =>
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            );
          async function save(label: string) {
            await button(label).click();
            const confirm = page.getByRole('checkbox');
            await confirm.check();
            await page.getByLabel('Your current password').fill(f.password);
            await fit();
            await Promise.all([
              page.waitForEvent('load'),
              button(label).click(),
            ]);
          }
          delete f.bindings.HASTABAZAAR_PRIVATE_MEDIA_KEYS;
          delete f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS;
          await page.goto(origin + '/admin/proof-maintenance');
          await page.getByText(/checks and copies are paused/i).waitFor();
          assert.equal(await button('Request a copy').count(), 0);
          await button('Practice recovery').click();
          await page.getByText(/Practice passed/).waitFor();
          await page.getByText(/Originals kept without encryption/).waitFor();
          assert.equal(await button('Test recovery').count(), 0);
          assert.equal((await f.info()).setup.verified, false);
          await fit();
          f.setKeys(f.first);
          await f.control('on');
          f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS = '{';
          await page.reload();
          await page.getByText(/restore a separate backup/).waitFor();
          assert.equal(await button('Test recovery').count(), 0);
          assert.equal(await button('Request a copy').count(), 0);
          await fit();
          f.setKeys(f.first);
          f.sqlite.exec(
            "UPDATE user_roles SET role='admin' WHERE user_id='owner'",
          );
          await page.reload();
          await page.getByText(/You can approve your own request/).waitFor();
          assert.equal(await button('Request a copy').count(), 1);
          await save('Test recovery');
          await page.getByText(/Recovery check passed/).waitFor();
          await page.getByText(/saved sample still opens/).waitFor();
          assert.equal(f.calls.gets.length, 0);
          await save('Request a copy');
          await page.getByText(/You requested this copy/).waitFor();
          assert.equal(f.files.size, 1);
          await button('Approve and switch').click();
          assert.equal(await page.getByLabel('Your current password').inputValue(), '');
          assert.equal(await page.getByRole('checkbox').isChecked(), false);
          await button('Go back').click();
          await save('Approve and switch');
          await page.getByText(/A verified copy is in use/).waitFor();
          assert.equal(f.files.size, 2);
          f.sqlite.exec(
            "UPDATE user_roles SET role='super_admin' WHERE user_id='owner'",
          );
          await page.reload();
          await page.getByText('Recover an older file').click();
          await save('Use retained original');
          await page.getByText(/You requested this copy/).waitFor();
          assert.equal(await button('Approve and switch').count(), 1);
          if (width === 1366) actor = 'owner';
          await page.reload();
          await save('Approve and switch');
          await page.getByText(/0 still use the original/).waitFor();
          await page
            .getByText(/Originals kept without encryption.*1/)
            .waitFor();
          assert.equal(f.files.size, 3);
          const restored = await f.open('seller');
          assert.equal(restored.status, 200, 'The seller can still open the recovered document');
          assert.deepEqual(Buffer.from(await restored.arrayBuffer()), f.source);
          await save('Request a copy');
          await f.control('off');
          delete f.bindings.HASTABAZAAR_PRIVATE_MEDIA_RECOVERY_KEYS;
          await page.reload();
          await page.getByText(/checks and copies are paused/i).waitFor();
          await page.getByText(/Last successful test/).waitFor();
          await page.getByText(/You can still cancel/).waitFor();
          assert.equal(await button('Approve and switch').count(), 0);
          await save('Cancel request');
          await page.getByText(/Request cancelled/).waitFor();
          assert.equal(await button('Cancel request').count(), 0);
          assert.equal(f.files.size, 3);
          await fit();
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
          f.dispose();
        }
      }
    } finally {
      await browser.close();
    }
  },
);
