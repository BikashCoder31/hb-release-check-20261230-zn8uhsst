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
import { warehouseFixture } from './helpers/warehouse-inventory-fixture';
import { controlPanel } from '../lib/control-centre/management';
import { sellerWarehouseBills } from '../lib/orders/warehouse-billing';

void test(
  'Print and scan a sample, enable stock, receive, inspect, pick, pack and release on phone and desktop',
  { timeout: 120000 },
  async () => {
    const api = await import('../app/api/admin/orders/inventory/route');
    const billing = await import('../app/api/warehouse-bills/route');
    const control = await import('../app/api/admin/control-centre/route');
    const bundle = await build({
      stdin: {
        sourcefile: 'warehouse-inventory.tsx',
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {WarehouseInventory} from './components/admin/warehouse-inventory';
   import {WarehouseBills} from './components/commerce/warehouse-bills';
   import {ControlCentre} from './components/admin/control-centre';
   const data=window.fixtureData;
   createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:data.seller?<WarehouseBills actorId="registered-owner" {...data.seller}/>:<WarehouseInventory actorId="reviewer" data={data}/>);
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
        const f = await warehouseFixture();
        state.actor = 'reviewer';
        state.db = f.db;
        f.sqlite
          .exec(`    CREATE TABLE IF NOT EXISTS user_credentials(user_id TEXT PRIMARY KEY REFERENCES users(id),password_hash TEXT NOT NULL,password_salt TEXT NOT NULL,password_version INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS user_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS account_email_verifications(user_id TEXT PRIMARY KEY,email TEXT,verified_at INTEGER);
    CREATE TABLE IF NOT EXISTS request_rate_limits(key TEXT PRIMARY KEY,request_count INTEGER,window_started_at INTEGER,expires_at INTEGER);`);
        const { hostedSessionHash, passwordRecord } =
          await import('../lib/auth/hosted-session');
        const cookie = 'hastabazaar_session=' + crypto.randomUUID(),
          secondCookie = 'hastabazaar_session=' + crypto.randomUUID(),
          testProof = crypto.randomUUID(),
          credential = await passwordRecord(testProof),
          now = Date.now();
        f.sqlite
          .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
          .run('reviewer', credential.hash, credential.salt, now, now);
        f.sqlite
          .prepare('INSERT INTO user_sessions VALUES(?,?,?,?,?)')
          .run(
            hostedSessionHash(new Headers({ cookie })),
            'reviewer',
            now + 600000,
            now,
            now,
          );
        const page = await browser.newPage({
          viewport: { width, height: 850 },
        });
        try {
          const errors: string[] = [];
          page.on('pageerror', (err) => errors.push(err.message));
          page.on('console', (msg) => {
            if (['warning', 'error'].includes(msg.type()))
              errors.push(msg.text());
          });
          page.setDefaultTimeout(11000);
          await page.route('**/*', async (route) => {
            try {
              const req = route.request(),
                url = new URL(req.url());
              if (url.origin !== origin) return route.abort();
              if (req.isNavigationRequest()) {
                const data =
                  url.pathname === '/admin/control-centre'
                    ? { actor: state.actor, initial: await controlPanel(f.db) }
                    : url.pathname === '/seller/finance'
                      ? {
                          seller: await sellerWarehouseBills(f.db, {
                            userId: 'registered-owner',
                            sellerId: 'registered',
                          }),
                        }
                      : await f.read();
                return route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><title>${url.pathname === '/admin/control-centre' ? 'Control Centre' : 'Warehouse stock'}</title><meta name="viewport" content="width=device-width,initial-scale=1">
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
                url.pathname === '/api/admin/orders/inventory' ||
                url.pathname === '/api/warehouse-bills' ||
                url.pathname === '/api/admin/control-centre'
              ) {
                assert.equal(req.headers()['x-hastabazaar-actor'], state.actor);
                const body = post(
                  url.pathname,
                  req.postDataJSON(),
                  state.actor,
                );
                if (state.actor !== 'registered-owner')
                  body.headers.set(
                    'Cookie',
                    state.actor === 'second' ? secondCookie : cookie,
                  );
                const res = url.pathname.endsWith('/inventory')
                  ? await api.POST(body)
                  : url.pathname === '/api/warehouse-bills'
                    ? await billing.POST(body)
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

          const capture = async (step: string) => {
            await fit();
            assert.equal(
              await page
                .locator(
                  'nextjs-portal,vite-error-overlay,webpack-dev-server-client-overlay',
                )
                .count(),
              0,
            );
            if (process.env.WAREHOUSE_QA_DIR)
              await page.locator('#station').screenshot({
                path:
                  process.env.WAREHOUSE_QA_DIR +
                  '/' +
                  step +
                  '-' +
                  width +
                  '.png',
              });
          };
          await page.goto(origin + '/admin/orders/inventory');
          assert.equal(page.url(), origin + '/admin/orders/inventory');
          assert.equal(await page.title(), 'Warehouse stock');
          await page.getByText(/New stock work is off/).waitFor();
          await capture('start');
          await button('Check printer and courier').click();
          await fit();
          const qr = await page
            .locator('main svg[aria-label="Test QR"]')
            .screenshot();
          await page.locator('input[type=file]').setInputFiles({
            name: 'sample.png',
            mimeType: 'image/png',
            buffer: qr,
          });
          await page.getByText('The code matches this sample.').waitFor();
          await page.emulateMedia({ media: 'print' });
          const printed = await page.locator('body').innerText();
          assert.match(printed, /TEST-/);
          assert.doesNotMatch(
            printed,
            /warehouse|stock|order|registered|receipt/i,
          );
          await page.emulateMedia({ media: 'screen' });
          const finish = async (id: string) => {
            await page.getByLabel(/I printed/).check();
            await button('Save scan').click();
            await page.getByText(/Step 2 of 4/).waitFor();
            assert.equal((await f.read()).checked, false);
            await page.reload();
            await page.getByText(/Step 2 of 4/).waitFor();
            await page.getByLabel('Courier name').fill('Fictional Express');
            await page.getByLabel('Courier test receipt').fill('DRILL-' + id);
            await page.getByLabel(/The courier accepted/).check();
            await fit();
            await button('Save handover').click();
            await page.getByText(/Step 3 of 4/).waitFor();
            await page
              .locator('#station')
              .getByText('Fictional Express · Receipt DRILL-' + id)
              .waitFor();
            await page.getByLabel('Tracking number').fill('TRACK-' + id);
            await page.getByLabel(/I saw the pickup/).check();
            await capture('tracking');
            await button('Save tracking').click();
            await page.getByText(/Step 4 of 4/).waitFor();
            await page
              .locator('#station')
              .getByText('Tracking number TRACK-' + id)
              .waitFor();
            await page
              .getByLabel('Return receipt', { exact: true })
              .fill('RETURN-' + id);
            await page.getByLabel(/I have the same/).check();
            await fit();
            await button('Confirm return').click();
            await page.getByText(/Staff check .* Valid until/).waitFor();
            assert.equal((await f.read()).checked, true);
          };
          await capture('scan');
          await finish('1');
          await f.setup('warehouseCustody');
          await page.goto(origin + '/admin/control-centre');
          await button('Manage Warehouse stock').click();
          await page.getByLabel('Availability').selectOption('on');
          await page
            .getByLabel('Reason for change')
            .fill('Check warehouse stock handling with staged parcels.');
          await button('Preview change').click();
          await page.getByLabel('Your password').fill(testProof);
          await button('Confirm change').click();
          await page
            .getByText('Warehouse stock saved.', { exact: false })
            .waitFor({ timeout: 11000 })
            .catch(async (err) => {
              throw Error(
                JSON.stringify([
                  String(err),
                  errors,
                  await page.getByRole('alert').allInnerTexts(),
                ]),
              );
            });
          f.sqlite
            .exec(`INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at) VALUES ('second','second','second@local.hastabazaar.test','Second staff member','active',1,1);
            INSERT INTO user_roles(user_id,role,assigned_at) VALUES ('second','super_admin',1)`);
          f.sqlite
            .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
            .run('second', credential.hash, credential.salt, now, now);
          f.sqlite
            .prepare('INSERT INTO user_sessions VALUES(?,?,?,?,?)')
            .run(
              hostedSessionHash(new Headers({ cookie: secondCookie })),
              'second',
              now + 600000,
              now,
              now,
            );
          await page.goto(origin + '/admin/control-centre');
          await button('Manage Warehouse bills').click();
          await page.getByLabel('Availability').selectOption('on');
          await page.getByLabel(/Storage fee per lot/).fill('25.75');
          await page
            .getByLabel('Reason for change')
            .fill('Check the fee for an isolated receipt.');
          await button('Preview change').click();
          await page.getByLabel('Your password').fill(testProof);
          await fit();
          await button('Send for approval').click();
          await page.getByText(/Warehouse bills sent for review/).waitFor();
          state.actor = 'second';
          await page.reload();
          await button('Approvals').click();
          await page
            .getByRole('combobox', { name: 'Decision', exact: true })
            .selectOption('approve');
          await page
            .getByLabel('Reason for this decision')
            .fill('Checked the fee and sample.');
          await page.getByLabel('Your password').fill(testProof);
          await button('Approve change').click();
          await page.getByText(/Warehouse bills approved and saved/).waitFor();
          state.actor = 'reviewer';
          await page.goto(origin + '/admin/orders/inventory');
          await button('New receipt').click();
          await page.getByLabel('Shop and item').selectOption('medium');
          await page.getByText(/one-time fee of NPR 25.75/).waitFor();
          await page.getByLabel('Packs received').fill('1');
          await page
            .getByLabel('Destination bin')
            .selectOption({ label: 'North · A1' });
          let index = 0;
          const complete = async (name: string) => {
            await page.getByLabel('Receipt number').fill('PAPER-' + ++index);
            await page
              .getByLabel('What did you check?')
              .fill('Shop and count confirmed.');
            await page.locator('form input[name="confirmed"]').check();
            await fit();
            await button(name).click();
            await page
              .locator('summary')
              .filter({ hasText: 'PAPER-' + index })
              .waitFor();
          };
          await complete('Receive stock');
          await page.getByText('Waiting for the shop owner').waitFor();
          state.actor = 'registered-owner';
          await page.goto(origin + '/seller/finance');
          await button('Review fee').click();
          await page.getByLabel(/I agree to pay NPR 25.75/).check();
          await fit();
          await button('Accept and issue bill').click();
          await page.getByText(/Bill issued/).waitFor();
          state.actor = 'reviewer';
          await page.goto(origin + '/admin/orders/inventory');
          await page.getByText(/Bills after credits NPR 25.75/).waitFor();
          await button('Credit this bill').click();
          await page
            .getByLabel('Reason for credit')
            .fill('Fictional fee returned in full.');
          await page.getByLabel(/Cancel this bill in full/).check();
          await fit();
          await button('Confirm credit').click();
          await page.getByText(/Credited in full/).waitFor();
          await page.getByText(/Bills after credits NPR 0.00/).waitFor();
          await fit();
          f.sqlite.exec(
            "UPDATE users SET status='suspended' WHERE id='second'",
          );
          await button('Pass inspection').click();
          await complete('Pass inspection');
          await button('Put on shelf').click();
          await page
            .getByLabel('Destination bin')
            .selectOption({ label: 'South · B2' });
          await complete('Put on shelf');
          await f.prepare('start_packing');
          await page.reload();
          await button('Pick for order').click();
          await page
            .getByLabel('Matching order')
            .selectOption(String(f.rows[0].id));
          await complete('Pick for order');
          await button('Pack order').click();
          await complete('Pack order');
          await page.getByText(/Wait for the shop/).waitFor();
          await f.prepare('ready_for_pickup');
          await f.setup('warehouseInventory', false);
          await page.reload();
          await button('Release for pickup').click();
          await complete('Release for pickup');
          await page.getByText('No open lots found.').waitFor();
          await fit();
          const previous = (await f.read()).station!;
          f.setClock(previous.expires);
          await page.reload();
          await page.getByText(/The last check expired/).waitFor();
          await button('Check printer and courier').click();
          await page.locator('input[type=file]').setInputFiles({
            name: 'previous.png',
            mimeType: 'image/png',
            buffer: qr,
          });
          await page.getByText(/different code/).waitFor();
          assert.equal(await button('Save scan').isDisabled(), true);
          await page
            .getByRole('radio', { name: 'Scanner', exact: true })
            .check();
          const scanner = page.getByLabel('Scan into this box');
          await scanner.pressSequentially((await f.read()).sample.code);
          await scanner.press('Enter');
          await page.getByText('The code matches this sample.').waitFor();
          await finish('2');
          assert.equal((await f.read()).station?.reference, 'DRILL-2');
          assert.equal((await f.read()).station?.scan?.method, 'scanner');
          assert.equal(await button('New receipt').count(), 0);
          await f.setup('warehouseInventory');
          await page.reload();
          await button('New receipt').waitFor();
          await button('Report a problem').click();
          await page
            .getByLabel('What went wrong?')
            .fill('Fictional sample unreadable.');
          await page.getByLabel(/I found a problem/).check();
          await fit();
          await button('Stop new stock work').click();
          await page.getByText(/Problem reported. New stock work/).waitFor();
          assert.equal(await button('New receipt').count(), 0);
          await capture('problem');
          assert.deepEqual(errors, []);
        } finally {
          state.db = null;
          await page.close();
          f.dispose();
        }
      }
    } finally {
      await browser.close();
    }
  },
);
