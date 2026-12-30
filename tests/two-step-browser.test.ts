import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { chromium } from 'playwright';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { totpAtCounter } from '../lib/security/crypto';
import { origin, twoStepFixture } from './helpers/two-step-fixture';
import { stubFixtureLink } from './helpers/browser-fixture-link';

void test(
  'Control Centre pause, setup, history and self-disable on phone and desktop',
  { timeout: 120_000 },
  async () => {
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {SecurityWorkspace} from './components/security/security-workspace';
        import {ControlCentre} from './components/admin/control-centre';
        createRoot(document.querySelector('main')).render(window.panel ?
          <ControlCentre actor="owner" initial={window.panel}/> : <SecurityWorkspace/>);`,
      },
      bundle: true,
      platform: 'browser',
      write: false,
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'links', setup: stubFixtureLink }],
    });
    const styles = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components/admin/control-centre.tsx';\n@source '../components/security/security-workspace.tsx';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
    });
    try {
      for (const width of [360, 1366])
        for (const role of ['customer', 'seller', 'admin', 'super_admin'] as const) {
          const required = role === 'super_admin';
          const f = await twoStepFixture(role, { pauseBeforeEnrollment: required });
          const page = await browser.newPage({
            viewport: { width, height: 850 },
            serviceWorkers: 'block',
          });
          const errors: string[] = [];
          try {
            page.setDefaultTimeout(6000);
            page.on('pageerror', (e) => errors.push(e.message));
            await page.route('**/*', async (route) => {
              const incoming = route.request();
              const url = new URL(incoming.url());
              if (url.origin !== origin) return route.abort();
              try {
                if (url.pathname === '/fixture.js')
                  return route.fulfill({
                    contentType: 'text/javascript',
                    body: bundle.outputFiles[0].text,
                  });
                if (url.pathname === '/styles.css')
                  return route.fulfill({
                    contentType: 'text/css',
                    body: styles,
                  });
                if (url.pathname === '/login')
                  return route.fulfill({
                    contentType: 'text/html',
                    body: 'Signed out',
                  });
                if (incoming.isNavigationRequest()) {
                  const panel =
                    url.pathname === '/admin/control-centre'
                      ? await controlPanel(f.db)
                      : null;
                  return route.fulfill({
                    contentType: 'text/html',
                    body: `<!doctype html>
                <meta name="viewport" content="width=device-width,initial-scale=1">
                <link rel="stylesheet" href="/styles.css"><main class="mx-auto max-w-5xl p-4"></main>
                <script>window.panel=${JSON.stringify(panel)}</script><script src="/fixture.js"></script>`,
                  });
                }
                if (url.pathname === '/api/admin/control-centre') {
                  assert.equal(
                    incoming.headers()['x-hastabazaar-actor'],
                    'owner',
                  );
                  const {password,expectsReview,...change}=incoming.postDataJSON();
                  assert.equal(password,'Synthetic owner confirmation');
                  assert.equal(expectsReview,false);
                  await saveControl(f.db,'owner',change,Date.now(),[],expectsReview);
                  return route.fulfill({ json: await controlPanel(f.db) });
                }
                if (url.pathname.startsWith('/api/security/')) {
                  const handler =
                    f.routes[
                      url.pathname.split('/').at(-1) as keyof typeof f.routes
                    ];
                  const response = await handler(
                    new Request(url, {
                      method: incoming.method(),
                      headers: await incoming.allHeaders(),
                      body: incoming.postData(),
                    }),
                  );
                  assert.equal(response.status, 200);
                  return route.fulfill({
                    status: response.status,
                    headers: Object.fromEntries(response.headers),
                    body: await response.text(),
                  });
                }
                return route.fulfill({ status: 204 });
              } catch (error) {
                errors.push(String(error));
                return route.fulfill({
                  status: 500,
                  json: { error: 'Fixture failed' },
                });
              }
            });
            const button = (name: string) =>
              page.getByRole('button', { name, exact: true });
            const fit = async () =>
              assert.equal(
                await page.evaluate(() => document.documentElement.scrollWidth),
                width,
              );
            const change = async (mode: 'on' | 'paused') => {
              await page.goto(origin + '/admin/control-centre');
              await button('Manage Set up two-step sign-in').click();
              await page.getByLabel('Availability').selectOption(mode);
              await page
                .getByLabel('Reason for change')
                .fill('Test optional setup');
              await button('Preview change').click();
              await fit();
              await page.getByLabel('Your password').fill('Synthetic owner confirmation');
              await button('Confirm change').click();
              await page
                .getByText('Set up two-step sign-in saved.', { exact: false })
                .waitFor();
            };
            if (!required) await change('paused');
            await page
              .context()
              .addCookies([
                {
                  name: 'hastabazaar_session',
                  value: f.token,
                  url: origin,
                  httpOnly: true,
                  secure: true,
                },
              ]);
            await page.goto(origin + '/security');
            const requiredMessage = page.getByText(/Two-step sign-in is required for your Super Admin account/);
            if (required) {
              await requiredMessage.waitFor();
              assert.equal(await page.getByText(/on hold/).count(), 0);
            } else {
              await page.getByText(/on hold/).waitFor();
              assert.equal(await button('Set up authenticator').count(), 0);
              await fit();
              await change('on');
              await page.goto(origin + '/security');
              await page.getByRole('heading', { name: 'Two-step verification is optional' }).waitFor();
            }
            await page.locator('#security-setup-password').fill(f.password);
            if (role === 'customer') {
              assert.equal(
                await page
                  .getByRole('link', { name: 'Return to my account' })
                  .getAttribute('href'),
                '/account',
              );
              assert.equal(await page.getByText(/Admin/).count(), 0);
            }
            await button('Set up authenticator').click();
            const key = await page.getByLabel('Manual setup key').inputValue();
            await button('Refresh security status').click();
            await page.getByRole('button', { name: 'Refresh security status', disabled: false }).waitFor();
            const optionalMessage = page.getByText(/You can still sign in as usual while you set up your app/);
            await (required ? requiredMessage : optionalMessage).waitFor();
            assert.equal(await (required ? optionalMessage : requiredMessage).count(), 0);
            await fit();
            await page
              .locator('#security-setup-code')
              .fill(totpAtCounter(key, Math.floor(Date.now() / 30_000)));
            await button('Confirm authenticator').click();
            const recovery = page.getByRole('list', {
              name: 'Single-use recovery codes',
            });
            const code = await recovery
              .getByRole('listitem')
              .first()
              .innerText();
            assert.equal(await recovery.getByRole('listitem').count(), 10);
            await fit();
            await page.getByRole('checkbox', { name: /I saved these/ }).check();
            await button('Activate two-step verification').click();
            await page
              .getByText('Turned on two-step sign-in', { exact: true })
              .waitFor();
            assert.equal(await recovery.count(), 0);
            await fit();
            const form = page.getByRole('form', {
              name: 'Disable two-step verification',
            });
            await form.getByLabel('Current password').fill(f.password);
            await form
              .getByRole('button', { name: 'Use a recovery code' })
              .click();
            await form.getByLabel('Recovery code', { exact: true }).fill(code);
            await form.getByRole('checkbox').check();
            await button('Disable two-step verification').click();
            await page.waitForURL(origin + '/login');
            assert.equal(f.notices.length, 2);
            assert.equal(
              (await f.store.readAccount('person'))?.value.status,
              required ? 'disabled' : 'pending',
            );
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
