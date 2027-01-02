import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { origin, state } from './helpers/cancellation-fulfillment-fixture';
import {
  stubFixtureLink,
  stubFixtureImage,
} from './helpers/browser-fixture-link';
import { deliveredLiveFinancialFixture } from './helpers/live-financial-lifecycle-fixture';
import { controlPanel } from '../lib/control-centre/management';
import {
  saveFormDraft,
  publishFormDraft,
} from '../lib/db/repositories/form-catalog';
import { getReviewExtras } from '../lib/db/repositories/review-extras';
import { reminderOptions, reviewFormOptions } from '../lib/reviews/tools';
import { renderToReadableStream } from 'react-dom/server';
import { createElement } from 'react';

Object.assign(globalThis, { customerFixtureElement: createElement });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/link')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export default "a"',
      };
    if (specifier === 'next/image')
      return {
        shortCircuit: true,
        url: 'data:text/javascript,export default function Image({unoptimized,...props}){return globalThis.customerFixtureElement("img",props)}',
      };
    return next(specifier, context);
  },
});

void test(
  'Super Admin changes order filters, words, paired tags and reminders through to buyer screens in English at 200% zoom',
  { timeout: 180000 },
  async (t) => {
    const [control, actions, review, forms, orders] = await Promise.all([
      import('../app/api/admin/control-centre/route'),
      import('../app/api/reviews/[id]/actions/route'),
      import('../app/api/products/[id]/reviews/route'),
      import('../app/api/forms/[formId]/route'),
      import('../app/account/orders/page'),
    ]);
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ControlCentre} from './components/admin/control-centre';
    import {ReviewForm} from './components/account/review-form';
    import {ReviewReminder} from './components/commerce/review-tools';
    const p=window.fixture;
    createRoot(document.querySelector('main')).render(p.panel?<ControlCentre actor="reviewer" initial={p.panel}/>:
      p.orderId?<ReviewReminder {...p}/>:<ReviewForm {...p}/>);
  `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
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
              contents: 'export function useRouter(){return {refresh(){}}}',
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
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
    });
    t.after(() => browser.close());
    for (const width of [375, 768, 1440]) {
      const f = await deliveredLiveFinancialFixture();
      const page = await browser.newPage({
        viewport: { width, height: 920 },
        serviceWorkers: 'block',
      });
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.setDefaultTimeout(9500);
      try {
        state.db = f.db;
        f.sqlite.exec("UPDATE users SET auth_subject=id WHERE id='reviewer'");
        const config = {
          formId: 'account.review',
          actorId: 'reviewer',
          actorRole: 'super_admin' as const,
          expectedPublishedVersion: 0,
          reason: 'Review on isolated accounts.',
          now: Date.now(),
        };
        const draft = await saveFormDraft(f.db, {
          ...config,
          config: { formId: config.formId, fields: [] },
          requestId: 'review-test-draft',
        });
        await publishFormDraft(f.db, {
          ...config,
          draftId: draft.id,
          expectedDraftRevision: draft.revision,
          requestId: 'review-test-publish',
        });
        await page.route('**/*', async (route) => {
          const r = route.request(),
            url = new URL(r.url());
          if (url.origin !== origin) return route.abort();
          try {
            const path = url.pathname;
            if (path === '/styles.css')
              return route.fulfill({ contentType: 'text/css', body: css });
            if (path === '/entry.js')
              return route.fulfill({
                contentType: 'text/javascript',
                body: bundle.outputFiles[0].text,
              });
            if (r.isNavigationRequest()) {
              const props = {
                actorId: f.buyerId,
                orderNumber: f.order.orderNumber,
              };
              let content = '';
              if (path === '/account/orders') {
                state.actor = f.buyerId;
                const screen = await orders.default({
                  searchParams: Promise.resolve(
                    Object.fromEntries(url.searchParams),
                  ),
                });
                content = await new Response(
                  await renderToReadableStream(screen),
                ).text();
              }
              const data = content
                ? null
                : path === '/settings'
                  ? { panel: await controlPanel(f.db) }
                  : path === '/orders'
                    ? {
                        ...props,
                        ...(await reminderOptions(f.db, f.buyerId)),
                        previous: null,
                        orderId: f.orderId,
                      }
                    : {
                        ...props,
                        orderItemId: f.orderItemId,
                        productId: f.productId,
                        ...(await reviewFormOptions(f.db)),
                      };
              return route.fulfill({
                contentType: 'text/html',
                body:
                  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css">' +
                  '<main class="mx-auto min-w-0 max-w-5xl p-4">' +
                  content +
                  '</main>' +
                  (content
                    ? ''
                    : '<script>window.fixture=' +
                      JSON.stringify(data).replaceAll('<', '\\u003c') +
                      '</script><script src="/entry.js"></script>'),
              });
            }
            if (path.startsWith('/api/product-media/'))
              return route.fulfill({
                contentType: 'image/svg+xml',
                body: '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"/>',
              });
            if (!path.startsWith('/api/'))
              return route.fulfill({ status: 204 });
            const bytes = r.postDataBuffer();
            const request = new Request(url, {
              method: r.method(),
              headers: await r.allHeaders(),
              body: bytes ? new Uint8Array(bytes).buffer : undefined,
            });
            state.actor = path.includes('/admin/') ? 'reviewer' : f.buyerId;
            const response = path.includes('/admin/')
              ? await control.POST(request)
              : path.includes('/forms/')
                ? await forms.GET(request, {
                    params: Promise.resolve({ formId: 'account.review' }),
                  })
                : path.includes('/actions')
                  ? await actions.POST(request, {
                      params: Promise.resolve({ id: f.orderId }),
                    })
                  : await review.POST(request, {
                      params: Promise.resolve({ id: f.productId }),
                    });
            if (!response.ok)
              errors.push(
                path +
                  ' ' +
                  response.status +
                  ' ' +
                  (await response.clone().text()),
              );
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
        const fits = async () => {
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            'overflow ' + width + ' ' + page.url(),
          );
          if (width > 700) {
            await page.evaluate(() => {
              document.documentElement.style.zoom = '2';
            });
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
              'zoom overflow ' + width + ' ' + page.url(),
            );
            await page.evaluate(() => {
              document.documentElement.style.zoom = '';
            });
          }
        };
        async function change(feature: string, edit: () => Promise<void>) {
          await page.goto(origin + '/settings');
          await button('Manage ' + feature).click();
          await edit();
          await page
            .getByLabel('Reason for change')
            .fill('Check this setting on the buyer’s orders.');
          await button('Preview change').click();
          await button('Confirm change')
            .waitFor()
            .catch(async () => {
              throw new Error(await page.getByRole('dialog').innerText());
            });
          await fits();
          await button('Confirm change').click();
          await page.getByText(feature + ' saved.', { exact: false }).waitFor();
        }
        await change('Review reminders', () =>
          page.getByLabel('Days before the next reminder').fill('3'),
        );
        await change('New product reviews', async () => {
          const group = page.getByRole('group', {
            name: 'Your rating',
            exact: true,
          });
          await group.getByRole('textbox').fill('Rate the item');
          assert.equal(await group.getByLabel('नेपाली').count(), 0);
        });
        await change('Quick review tags', async () => {
          await page.getByRole('checkbox', { name: 'Show pair 3' }).uncheck();
          const group = page.getByRole('group', {
            name: 'Well made',
            exact: true,
          });
          await group.getByRole('textbox').fill('Good finish');
          assert.equal(await group.getByLabel('नेपाली').count(), 0);
          await button('Move pair 2 up').click();
        });
        const search = encodeURIComponent(f.order.orderNumber);
        await page.goto(origin + '/account/orders?tab=delivered&q=' + search);
        const tabs = page.getByRole('navigation', {
          name: 'Order status filters',
        });
        const current = tabs.locator('[aria-current="page"]');
        const extra = tabs.getByRole('link', {
          name: /Payment checks|Multiple shops/,
        });
        const rate = page
          .getByRole('region', { name: 'Order list' })
          .getByRole('link', { name: 'Rate items' });
        await rate.waitFor();
        assert.equal(await extra.count(), 2);
        const oldLinks = await extra.evaluateAll((links) =>
          links.map((link) => (link as HTMLAnchorElement).href),
        );
        await change('Payment and parcel filters', async () => {
          await page.getByLabel('Availability').selectOption('off');
        });
        for (const link of oldLinks) {
          await page.goto(link);
          assert.match(await current.innerText(), /^Active/);
          assert.equal(await extra.count(), 0);
          assert.equal(
            await page.getByRole('searchbox').inputValue(),
            f.order.orderNumber,
          );
          await fits();
        }
        await tabs.getByRole('link', { name: /Delivered/ }).click();
        await rate.waitFor();
        await page.getByRole('link', { name: 'Order details' }).waitFor();
        await fits();
        await change('Payment and parcel filters', async () => {
          await page.getByLabel('Availability').selectOption('on');
        });
        await page.goto(oldLinks[0]);
        assert.match(await current.innerText(), /^Payment checks/);
        await tabs.getByRole('link', { name: /Multiple shops/ }).click();
        await page.getByText(/Each shop packs its own parcel/).waitFor();
        assert.match(await current.innerText(), /^Multiple shops/);
        await fits();
        await page.goto(origin + '/orders');
        await button('Remind me in 3 days').click();
        await page.getByText(/Reminder paused for 3 days/).waitFor();
        await fits();
        assert.equal((await reminderOptions(f.db, f.buyerId)).previous.size, 0);
        await page.goto(origin + '/review');
        await page.getByText('Rate the item', { exact: false }).waitFor();
        await fits();
        assert.equal(await page.locator('[name=rating]:checked').count(), 0);
        assert.equal(await page.locator('[name=reviewTags]').count(), 4);
        await page.getByRole('checkbox', { name: 'Good finish' }).check();
        await page.getByRole('checkbox', { name: 'Looks different' }).check();
        assert.equal(await button('नेपाली').count(), 0);
        assert.doesNotMatch(await page.locator('body').innerText(), /[\u0900-\u097f]/u);
        assert.ok(
          await page.getByRole('checkbox', { name: 'Good finish' }).isChecked(),
        );
        await page.locator('[name=rating]').first().focus();
        await page.keyboard.press('Space');
        await fits();
        await button('Submit review').click();
        await page.getByText(/Thank you/).waitFor();
        const id = String(
          f.sqlite.prepare('SELECT id FROM product_reviews').get()!.id,
        );
        const saved = (await getReviewExtras(f.db, [id], true)).tagWords.get(
          id,
        );
        assert.deepEqual(Object.keys(saved ?? {}), [
          'well_made',
          'looks_different',
        ]);
        assert.equal(saved?.well_made?.ne, 'राम्रो बनेको छ');
        assert.deepEqual(errors, []);
      } catch (error) {
        assert.deepEqual(errors, []);
        throw error;
      } finally {
        await page.close();
        state.db = null;
        f.dispose();
      }
    }
  },
);
