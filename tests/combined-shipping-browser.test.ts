import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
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
import { combinedFixture } from './helpers/combined-shipping-fixture';
import { readCustomerOrderParcels } from '../lib/orders/customer-parcels';
import { controlPanel } from '../lib/control-centre/management';
import { saveDeliveryPartner } from '../lib/delivery/partners';
import { listAdminOrderParcels } from '../lib/operations/parcels';
import { findOrderTracking } from '../lib/db/repositories/order-tracking';

void test(
  'Super Admin works alone or with a reviewer to enable, approve and track shared pickups on phone and desktop',
  { timeout: 120000 },
  async () => {
    // Substitute only the signed-in test session and password proof.
    // The real route validates intent, staff roles, rate limits and setup.
    registerHooks({
      resolve(specifier, context, next) {
        if (specifier !== '@/lib/security/request')
          return next(specifier, context);
        const source = `
          export class SecurityRequestError extends Error {}
          export function securityActor(){
            const id=globalThis.cancellationFulfillmentFixture.actor;
            return {actor:{id,role:'super_admin',authSubject:id,sessionHash:'fixture',
              raw:{accountId:id,userId:id}}};
          }
          export function freshPassword(db,actor,value){
            if(value!=='fixture proof')throw new Error('Fixture confirmation missing');
            return {hash:'fixture'};
          }
          export function liveActorGuards(){return []}
        `;
        return {
          url: 'data:text/javascript,' + encodeURIComponent(source),
          shortCircuit: true,
        };
      },
    });
    const api = await import('../app/api/admin/orders/combined-shipping/route');
    const settings = await import('../app/api/admin/control-centre/route');

    const bundle = await build({
      stdin: {
        sourcefile: 'combined-shipping.tsx',
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {ParcelControls} from './components/admin/parcel-controls';
   import {CombinedShipping} from './components/admin/combined-shipping';
   import {ControlCentre} from './components/admin/control-centre';
   import { CustomerParcelCard } from './components/commerce/customer-parcel-card';
   import { customerParcelState } from './lib/orders/customer-parcel-state';
   const data=window.fixtureData;
   createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:data.parcels?<ParcelControls {...data}/>:data.buyer?data.buyer.map((p,i)=><CustomerParcelCard key={i} title={p.sellerName || ('Parcel '+(i+1))} parcel={p} state={customerParcelState(p)}/>):<CombinedShipping {...data} local/>);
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
      for (const { width, returning } of [320, 1366].flatMap((width) => [
        { width, returning: false },
        { width, returning: true },
      ])) {
        const f = await combinedFixture(true, { solo: !returning });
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
                    ? { actor: state.actor, initial: await controlPanel(f.db) }
                    : url.pathname === '/parcels'
                      ? {
                          orderId: f.orderId,
                          actorId: state.actor,
                          parcels: await listAdminOrderParcels(f.db, f.orderId),
                          records: [],
                          compensation: [],
                          canPrepare: false,
                          isSuperAdmin: true,
                        }
                      : url.pathname === '/track'
                        ? {
                            buyer: (
                              await findOrderTracking(
                                f.db,
                                f.placed.orderNumber,
                                'buyer@example.test',
                              )
                            )?.parcels,
                          }
                        : url.pathname === '/buyer'
                          ? {
                              buyer: (
                                await readCustomerOrderParcels(f.db, [
                                  f.orderId,
                                ])
                              ).get(f.orderId),
                            }
                          : {
                              actorId: state.actor,
                              data: await f.desk(state.actor),
                            };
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
                url.pathname === '/api/admin/orders/combined-shipping' ||
                url.pathname === '/api/admin/control-centre'
              ) {
                assert.equal(req.headers()['x-hastabazaar-actor'], state.actor);
                const handler =
                  url.pathname === '/api/admin/control-centre' ? settings : api;
                const res = await handler.POST(
                  post(url.pathname, req.postDataJSON(), state.actor),
                );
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

          const desk = async () => page.goto(origin + '/desk');
          await desk();
          await page.getByText(/New groups are off/).waitFor();
          await page.getByText(/Local test only/).waitFor();
          await page.goto(origin + '/admin');
          await button('Manage Send parcels together').click();
          await page.getByLabel('Availability').selectOption('on');
          await page
            .getByLabel('Reason for change')
            .fill('Test the shared pickup process.');
          await button('Preview change').click();
          await page.getByLabel('Your password').fill('fixture proof');
          if (!returning) {
            await button('Confirm change').click();
            await page.getByText('Send parcels together saved.').waitFor();
          } else {
            await button('Send for approval').click();
            await button('Check pending changes · 1').waitFor();
            state.actor = 'reviewer';
            if (width === 320) {
              // The last valid manual courier disappears after the preview.
              const pending = (await controlPanel(f.db)).requests.find(
                (r) => r.change.key === 'combinedShipping',
              )!;
              await saveDeliveryPartner(f.db, 'owner', {
                ...f.partner,
                status: 'not_in_use',
                expectedRevision: 1,
                requestId: 'stop-before-approval',
              });
              const blocked = await settings.POST(
                post(
                  '/api/admin/control-centre',
                  {
                    key: 'combinedShipping',
                    decision: 'approve',
                    id: pending.id,
                    reason: 'Check setup again before approval.',
                    password: 'fixture proof',
                  },
                  state.actor,
                ),
              );
              assert.equal(blocked.status, 409);
              assert.match(await blocked.text(), /manual courier/);
              assert.equal((await f.desk()).active, false);
              await saveDeliveryPartner(f.db, 'owner', {
                ...f.partner,
                expectedRevision: 2,
                requestId: 'restore-before-approval',
              });
            }
            await page.reload();
            await button('Approvals').click();
            await page
              .getByRole('combobox', { name: 'Decision', exact: true })
              .selectOption('approve');
            await page
              .getByLabel('Reason for this decision')
              .fill('Verified the operating controls.');
            await page.getByLabel('Your password').fill('fixture proof');
            await button('Approve change').click();
            await page
              .getByText('Send parcels together approved and saved.')
              .waitFor();
          }
          state.actor = 'owner';
          await desk();
          const save = async (name: string) => {
            await page
              .getByLabel(/Staff note/)
              .fill('Checked with the example courier.');
            await page.locator('input[name=confirmed]').check();
            await fit();
            await button(name).click();
          };
          await button('Save quote').click();
          await page
            .getByRole('combobox', { name: /Courier/ })
            .selectOption('hand');
          await page.getByLabel(/Total weight/).fill('900');
          await page.getByLabel(/Quoted fee/).fill('145.25');
          await page.getByLabel('Quote number').fill('TEST-001');
          await page.getByLabel('Outer seal number').fill('SEAL-002');
          await save('Save quote');
          await button('Approve pickup').waitFor();
          assert.equal(await button('Record pickup').count(), 0);
          if (returning) {
            state.actor = 'reviewer';
            await desk();
          }
          await page.getByText(/Quote NPR 145.25/).waitFor();
          await button('Approve pickup').click();
          await save('Approve pickup');
          await button('Record pickup').waitFor();
          const approved = (await f.desk()).rows[0].plan!;
          assert.equal(approved.maker, 'owner');
          assert.equal(approved.reviewer, returning ? 'reviewer' : 'owner');
          await page.goto(origin + '/parcels');
          await page.getByText(/One pickup is approved/).waitFor();
          assert.equal(await page.getByRole('combobox').count(), 0);
          await fit();
          state.actor = 'owner';
          await desk();
          await button('Record pickup').click();
          await page
            .getByLabel('Tracking number', { exact: true })
            .fill('TRACK-123');
          await save('Record pickup');
          await button('Confirm delivery').waitFor();
          await fit();
          await page.goto(origin + '/buyer');
          const links = page.getByRole('link', { name: 'Track parcel' });
          await links.first().waitFor();
          assert.equal(await links.count(), 2);
          for (const link of await links.all())
            assert.equal(
              await link.getAttribute('href'),
              'https://track.example.test/TRACK-123',
            );
          await page.goto(origin + '/track');
          await page
            .getByText(/one tracking number/)
            .first()
            .waitFor();
          assert.equal(await links.count(), 2);
          const text = await page.locator('main').innerText();
          assert.match(text, /one tracking number/);
          assert.doesNotMatch(
            text,
            /SEAL-|145.25|warehouse|TEST-001|courier quote/i,
          );
          await fit();
          await page.goto(origin + '/parcels');
          await page.getByText(/Record each courier receipt once/).waitFor();
          assert.equal(
            await page.locator('option[value="deliver"]').count(),
            0,
          );
          assert.equal(
            await page.locator('option[value="record_cost"]').count(),
            2,
          );
          await fit();
          await desk();
          await button('Report missed delivery').click();
          await page
            .getByLabel('Reason for missed delivery')
            .selectOption('not_reached');
          await save('Report missed delivery');
          await button('Retry delivery').waitFor();
          await page
            .getByText(/Customer could not be reached/)
            .first()
            .waitFor();
          await page.goto(origin + '/buyer');
          await page
            .getByText(/courier couldn’t reach you/)
            .first()
            .waitFor();
          await fit();
          await desk();
          if (returning) {
            await button('Start return').click();
            await save('Start return');
            await button('Confirm return').waitFor();
            await page.goto(origin + '/buyer');
            await page
              .getByText('Going back to the returns team')
              .first()
              .waitFor();
            await fit();
            await desk();
            await button('Confirm return').click();
            await save('Confirm return');
            await page
              .locator('#history')
              .getByText(/· Returned/)
              .waitFor();
            await page.goto(origin + '/track');
            await page
              .getByText('Received by the returns team')
              .first()
              .waitFor();
            assert.equal(
              await page.getByText('Received by the returns team').count(),
              2,
            );
            await fit();
            assert.deepEqual(errors, []);
            continue;
          }
          await button('Retry delivery').click();
          await save('Retry delivery');
          await button('Confirm delivery').waitFor();
          await button('Confirm delivery').click();
          await save('Confirm delivery');
          await page
            .locator('#history')
            .getByText(/· Delivered/)
            .waitFor();
          await page.goto(origin + '/buyer');
          await page
            .getByRole('heading', { name: 'Delivered' })
            .first()
            .waitFor();
          await fit();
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
