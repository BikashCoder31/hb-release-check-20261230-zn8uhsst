import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { packingMedia } from './helpers/fulfilment-fixture';
import {
  origin,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { packingHelp } from '../lib/orders/packing-help';
import { photosForPacking } from '../lib/orders/packing-photos';
import { controlPanel } from '../lib/control-centre/management';
import { readControl } from '../lib/control-centre/access';

void test(
  'two owners approve one shop, seller removes then grants help, staff start and the seller adds private evidence on small and large screens',
  { timeout: 160000 },
  async () => {
    const settings = await import('../app/api/admin/control-centre/route');
    const help = await import('../app/api/orders/packing-help/route');
    const photos = await import(
      '../app/api/seller/orders/[id]/dispatch-evidence/route'
    );
    const bundle = await build({
      stdin: {
        sourcefile: 'assistance.tsx',
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ControlCentre} from './components/admin/control-centre';
    import {PackingHelp} from './components/commerce/packing-help';
    import {SellerOrderFulfillmentActions} from './components/seller/order-fulfillment-actions';
    const p=window.fixtureData;
    createRoot(document.querySelector('main')).render(p.initial?<ControlCentre {...p}/>:<>
      <h1>Order details</h1>
      {p.view&&<PackingHelp actorId={p.actorId} orderId={p.orderId} view={p.view}/>}
      {p.items&&<SellerOrderFulfillmentActions {...p}/>}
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
      for (const width of [360, 1366]) {
        const f = await commerceOrderFixture(true);
        const { bindings, objects } = packingMedia();
        Object.assign(state, { db: f.database, media: bindings });
        const page = await browser.newPage({
          viewport: { width, height: 840 },
        });
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.setDefaultTimeout(12000);
        try {
          f.sqlite.exec(
            "INSERT INTO user_roles(user_id,role,assigned_at) VALUES('staff','super_admin',1)",
          );
          let actorId = 'owner';
          const db = f.database;
          const sellerId = 'seller-a';
          const orderId = f.orderId;
          const button = (name: string) =>
            page.getByRole('button', { name, exact: true });
          const fit = async () =>
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            );
          await page.route('**/*', async (route) => {
            try {
              const req = route.request(),
                url = new URL(req.url());
              if (url.origin !== origin) return route.abort();
              if (req.isNavigationRequest()) {
                const admin = url.pathname === '/admin';
                const seller = url.pathname === '/seller';
                if (!admin) actorId = seller ? 'user-a' : 'owner';
                const data = admin
                  ? {
                      actor: actorId,
                      initial: await controlPanel(db),
                      initialUpdate: 13,
                      categories: [{ id: 'cat', nameEn: 'Craft' }],
                      proofStatus: 'encrypted',
                      setup: { proofKeys: true, packingPhotoRecords: true },
                    }
                  : {
                      actorId,
                      orderId,
                      view: (
                        await packingHelp(
                          db,
                          {
                            role: seller ? 'seller' : 'staff',
                            id: actorId,
                            authSubject: actorId,
                          },
                          orderId,
                          sellerId,
                        )
                      )?.view,
                      items: seller
                        ? f.sqlite
                            .prepare(
                              "SELECT id,product_name_snapshot AS productName,quantity,fulfillment_status AS fulfillmentStatus FROM order_items WHERE seller_id='seller-a'",
                            )
                            .all()
                        : null,
                      photoNeeds: seller
                        ? (
                            await photosForPacking(
                              db,
                              orderId,
                              sellerId,
                              actorId,
                            )
                          ).needs
                        : [],
                      photosAvailable: true,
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
              if (req.method() !== 'POST')
                return route.fulfill({ status: 204 });
              assert.equal(req.headers()['x-hastabazaar-actor'], actorId);
              state.actor = actorId;
              const response = url.pathname.endsWith('/dispatch-evidence')
                ? await photos.POST(
                    new Request(url, {
                      method: 'POST',
                      headers: {
                        origin,
                        'content-type': req.headers()['content-type'],
                        'X-Hastabazaar-Actor': actorId,
                      },
                      body: new Uint8Array(req.postDataBuffer()!),
                    }),
                    { params: Promise.resolve({ id: orderId }) },
                  )
                : await (
                    url.pathname.endsWith('/packing-help') ? help : settings
                  ).POST(post(url.pathname, req.postDataJSON(), actorId));
              const text = await response.text();
              if (!response.ok) errors.push(text);
              return route.fulfill({
                status: response.status,
                contentType: 'application/json',
                body: text,
              });
            } catch (error) {
              errors.push(String(error));
              return route.fulfill({ status: 500 });
            }
          });
          await page.goto(origin + '/seller');
          await button('Start preparing').waitFor();
          assert.equal(
            await page.getByText('Staff help with packing').count(),
            0,
          );
          await page.goto(origin + '/staff');
          await page.getByRole('heading', { name: 'Order details' }).waitFor();
          assert.equal(
            await button('I started preparing these items').count(),
            0,
          );
          for (const [key, name] of [
            ['assistedPacking', 'Staff help with packing'],
            ['packingPhotos', 'Private packing photos'],
          ] as const) {
            actorId = 'owner';
            await page.goto(origin + '/admin');
            await button('Manage ' + name).click();
            await page.getByLabel('Availability').selectOption('selected');
            await page.getByRole('checkbox', { name: /Shop a/ }).check();
            if (key === 'packingPhotos') {
              await page.getByText(/Fragile categories · 0/).click();
              await page.getByRole('checkbox', { name: 'Craft' }).check();
              await page.getByLabel('Ask for a photo from (Rs)').fill('200');
            }
            await fit();
            await page
              .getByLabel('Reason for change')
              .fill('Use the shop packing pilot.');
            await button('Preview change').click();
            await page.getByLabel('Your password').fill('isolated test');
            await button('Send for approval').click();
            await page
              .getByText(name + ' sent for review.', { exact: false })
              .waitFor();
            assert.equal((await readControl(db, key, sellerId)).enabled, false);
            actorId = 'staff';
            await page.goto(origin + '/admin');
            await button('Approvals').click();
            if (key === 'packingPhotos')
              await page
                .getByText('Fragile categories Craft', { exact: false })
                .waitFor();
            await page
              .getByRole('combobox', { name: 'Decision', exact: true })
              .selectOption('approve');
            await page
              .getByLabel('Reason for this decision')
              .fill('Checked that this shop can use it.');
            await page.getByLabel('Your password').fill('isolated test');
            await fit();
            await button('Approve change').click();
            await page.getByText(name + ' approved and saved.').waitFor();
            assert.equal((await readControl(db, key, sellerId)).enabled, true);
            assert.equal(
              (await readControl(db, key, 'seller-b')).enabled,
              false,
            );
          }
          await page.goto(origin + '/seller');
          const invite = async () => {
            await page
              .getByText('Staff help with packing', { exact: true })
              .click();
            await fit();
            await button('Allow staff to start this order').click();
            await button('Remove staff access').waitFor();
          };
          await invite();
          await button('Remove staff access').click();
          await button('Start preparing').waitFor();
          await page.waitForFunction(
            () =>
              (
                window as unknown as {
                  fixtureData: { view: { action: string } };
                }
              ).fixtureData.view?.action === 'invite',
          );
          await invite();
          await page.goto(origin + '/staff');
          await button('I started preparing these items').waitFor();
          await fit();
          await button('I started preparing these items').click();
          await page.waitForFunction(
            () =>
              (
                window as unknown as {
                  fixtureData: { view: { history: { action: string }[] } };
                }
              ).fixtureData.view?.history[0]?.action === 'start',
          );
          await page.goto(origin + '/seller');
          const ready = button('Mark ready for pickup');
          await ready.waitFor();
          assert.equal(await ready.isDisabled(), true);
          await fit();
          await page.locator('input[type=file]').setInputFiles({
            name: 'box.png',
            mimeType: 'image/png',
            buffer: Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgYGAAAAAEAAGjChXjAAAAAElFTkSuQmCC',
              'base64',
            ),
          });
          await button('Save private photo').click();
          await page.getByText('Private photo saved.').waitFor();
          assert.equal(await ready.isDisabled(), false);
          assert.equal(objects.size, 1);
          await fit();
          actorId = 'owner';
          await page.goto(origin + '/admin');
          await button('Manage Private packing photos').click();
          await page.getByLabel('Availability').selectOption('paused');
          await page
            .getByLabel('Reason for change')
            .fill('Pause requests while keeping earlier evidence.');
          await button('Preview change').click();
          await button('Confirm change').click();
          await page
            .getByText('Private packing photos saved.', { exact: false })
            .waitFor();
          await page.goto(origin + '/seller');
          await ready.waitFor();
          assert.equal(await page.getByText('Private photo saved.').count(), 0);
          assert.equal(await page.locator('input[type=file]').count(), 0);
          assert.equal(objects.size, 1);
          assert.deepEqual(errors, []);
        } catch (error) {
          throw new Error(
            String(error) +
              ' ' +
              errors.join(' ') +
              ' ' +
              (await page.locator('body').innerText()).slice(-550),
            { cause: error },
          );
        } finally {
          Object.assign(state, { db: null, media: undefined });
          await page.close();
          await f.dispose();
        }
      }
    } finally {
      await browser.close();
    }
  },
);
