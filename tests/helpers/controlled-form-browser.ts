import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import type { Page, Locator } from 'playwright';
import { origin, post, state } from './cancellation-fulfillment-fixture';
import { stubFixtureImage, stubFixtureLink } from './browser-fixture-link';
import { controlPanel } from '../../lib/control-centre/management';

type Surface = {
  db: D1Database;
  admin: string;
  actor: string;
  adminProof?: { cookie: string; password: string };
  route: string;
  props: () => Promise<unknown>;
  send: (request: Request) => Promise<Response>;
  dispose: () => void | Promise<void>;
};
type Controls = {
  page: Page;
  fit: () => Promise<void>;
  button: (name: string) => Locator;
  switchMode: (mode: string) => Promise<void>;
};

// Use production components and handlers with synthetic database bindings.
// Every browser request is intercepted, including styles and navigation.
export async function verifyControlledForm(
  feature: string,
  contents: string,
  fixture: () => Promise<Surface>,
  check: (controls: Controls) => Promise<void>,
) {
  const settings = await import('../../app/api/admin/control-centre/route');
  const bundle = await build({
    stdin: {
      sourcefile: 'controlled.tsx',
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents,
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
          stubFixtureImage(b);
          b.onResolve({ filter: /^next\/navigation$/ }, () => ({
            path: 'navigation',
            namespace: 'fixture',
          }));
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents:
              'export function useRouter(){return {refresh(){location.reload()},push(url){location.assign(url)}}}',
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
      const f = await fixture();
      state.db = f.db;
      const page = await browser.newPage({
        viewport: { width, height: 840 },
      });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.setDefaultTimeout(9000);
      try {
        await page.route('**/*', async (route) => {
          const request = route.request(),
            url = new URL(request.url());
          if (url.origin !== origin) return route.abort();
          try {
            if (request.isNavigationRequest()) {
              const data =
                url.pathname === '/admin'
                  ? { actor: f.admin, initial: await controlPanel(f.db) }
                  : await f.props();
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
            const admin = url.pathname === '/api/admin/control-centre';
            if (admin || url.pathname === f.route) {
              state.actor = admin ? f.admin : f.actor;
              assert.equal(
                request.headers()['x-hastabazaar-actor'],
                state.actor,
              );
              const input = post(
                url.pathname,
                request.postDataJSON(),
                state.actor,
              );
              if (admin && f.adminProof)
                input.headers.set('Cookie', f.adminProof.cookie);
              const response = admin
                ? await settings.POST(input)
                : await f.send(input);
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

        const switchMode = async (mode: string) => {
          await page.goto(origin + '/admin');
          await button('Manage ' + feature).click();
          await page.getByLabel('Availability').selectOption(mode);
          if (mode === 'selected')
            await page.getByRole('checkbox', { name: /Shop a/ }).check();
          await page
            .getByLabel('Reason for change')
            .fill('Test this feature on a synthetic account.');
          await button('Preview change').click();
          if (f.adminProof && (await page.getByLabel('Your password').count()))
            await page.getByLabel('Your password').fill(f.adminProof.password);
          await button('Confirm change').click();
          await page.getByText(feature + ' saved.', { exact: false }).waitFor();
        };
        await check({ page, button, fit, switchMode });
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
}
