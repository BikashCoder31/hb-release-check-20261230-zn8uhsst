import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { actionableOrderFixture } from './helpers/order-response-fixture';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { questionCard } from '../lib/products/question-source';
import { controlPanel, saveControl } from '../lib/control-centre/management';

const context = {
  db: null as D1Database | null,
  user: null as { userId: string; email: string } | null,
};
Object.assign(globalThis, { questionFixture: context });
registerHooks({
  resolve(path, ctx, next) {
    const stub =
      path === 'cloudflare:workers'
        ? 'export const env={get DB(){return globalThis.questionFixture.db}}'
        : path === '@/app/auth'
          ? 'export async function getAuthenticatedUser(){return globalThis.questionFixture.user} export const requireAuthenticatedUser=getAuthenticatedUser;'
          : path === 'next/navigation'
            ? 'export function redirect(path){throw new Error(path)}'
            : null;
    return stub
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(stub),
          shortCircuit: true,
        }
      : next(path, ctx);
  },
});
void test(
  'real enquiry routes and Control Centre from buyer to shop to public answer and private quote, phone and desktop',
  { timeout: 120000 },
  async () => {
    const bundle = await build({
      stdin: {
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {ProductQuestions,QuestionInbox} from './components/commerce/product-questions';
  import {ControlCentre} from './components/admin/control-centre';
  const props=window.props;
  createRoot(document.querySelector('main')).render(props.initial?<ControlCentre {...props}/>:props.audience?<QuestionInbox {...props}/>:props.card?<ProductQuestions {...props}/>:<p>Questions paused</p>);
 `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'link', setup: stubFixtureLink }],
    });
    const css = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components/commerce/product-questions.tsx';\n@source '../components/admin/control-centre.tsx';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const api = await import('../app/api/product-questions/route');
    const settings = await import('../app/api/admin/control-centre/route');
    const { chromium } = (await import(
      process.env.PLAYWRIGHT_MODULE ?? 'playwright'
    )) as typeof import('playwright');
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
    });
    try {
      for (const width of [360, 1366]) {
        const f = await actionableOrderFixture({ madeToOrder: true });
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          serviceWorkers: 'block',
        });
        const errors: string[] = [];
        try {
          context.db = f.db;
          assert.ok(
            f.sqlite
              .prepare('PRAGMA database_list')
              .all()
              .every((row) => row.file === ''),
          );
          f.sqlite.exec(
            "UPDATE users SET auth_subject=id WHERE id IN('customer','registered-owner','reviewer')",
          );
          f.sqlite.exec("UPDATE user_roles SET user_id='registered-owner' WHERE user_id='reviewer' AND role='super_admin'");
          const origin = 'http://localhost:3018';
          page.setDefaultTimeout(6500);
          page.on('pageerror', (e) => errors.push(e.message));
          await page.route('**/*', async (route) => {
            const incoming = route.request(),
              url = new URL(incoming.url());
            if (url.origin !== origin) return route.abort();
            try {
              if (incoming.isNavigationRequest()) {
                const path = url.pathname;
                const actor =
                  path === '/guest'
                    ? null
                    : path === '/seller' || path === '/staff' || path === '/control'
                      ? 'registered-owner'
                      : 'customer';
                context.user = actor
                  ? { userId: actor, email: actor + '@local.hastabazaar.test' }
                  : null;
                const props =
                  path === '/control'
                    ? { initial: await controlPanel(f.db), actor }
                    : path === '/product' || path === '/guest'
                      ? {
                          card: await questionCard(f.db, f.productId, actor),
                          actor,
                          signIn: '/login',
                        }
                      : { actor, audience: path.slice(1) };
                return route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
             <link rel="stylesheet" href="/styles.css"><main class="mx-auto max-w-4xl p-4"></main>
             <script>window.props=${JSON.stringify(props)}</script><script src="/app.js"></script>`,
                });
              }
              if (url.pathname === '/styles.css')
                return route.fulfill({ contentType: 'text/css', body: css });
              if (url.pathname === '/app.js')
                return route.fulfill({
                  contentType: 'text/javascript',
                  body: bundle.outputFiles[0].text,
                });
              if (
                ![
                  '/api/product-questions',
                  '/api/admin/control-centre',
                ].includes(url.pathname)
              )
                return route.abort();
              const req = new Request(url, {
                method: incoming.method(),
                headers: incoming.headers(),
                body: incoming.postData(),
              });
              if (
                url.pathname === '/api/admin/control-centre' &&
                JSON.parse(incoming.postData()!).key === 'customProduction'
              ) {
                // The fixture has no hosted password session. Exercise the editor and
                // server transaction here. The signed route is covered separately.
                const { password, expectsReview, ...change } = JSON.parse(
                  incoming.postData()!,
                );
                assert.equal(context.user?.userId, 'registered-owner');
                assert.equal(password, 'fixture proof');
                await saveControl(
                  f.db,
                  'registered-owner',
                  change,
                  Date.now(),
                  [],
                  expectsReview,
                );
                return route.fulfill({ json: await controlPanel(f.db) });
              }
              const response =
                url.pathname === '/api/admin/control-centre'
                  ? await settings.POST(req)
                  : incoming.method() === 'GET'
                    ? await api.GET(req)
                    : await api.POST(req);
              const body = await response.text();
              if (!response.ok)
                errors.push(String(response.status) + ' ' + body);
              if (url.pathname === '/api/product-questions')
                assert.match(
                  response.headers.get('Cache-Control') ?? '',
                  /private, no-store/,
                );
              return route.fulfill({
                status: response.status,
                contentType: 'application/json',
                body,
              });
            } catch (error) {
              errors.push(String(error));
              return route.abort();
            }
          });
          const go = async (path: string) => {
            await page.goto(origin + '/' + path);
          };
          const button = (name: string) =>
            page.getByRole('button', { name, exact: true });
          const openInbox = async (role: string) => {
            await go(role);
            await page
              .getByText(
                role === 'staff'
                  ? 'Review public product answers'
                  : 'Product questions',
                { exact: true },
              )
              .click();
          };
          const fits = async () =>
            assert.ok(
              await page.evaluate(
                () =>
                  document.documentElement.scrollWidth <= window.innerWidth + 1,
              ),
              'Overflow on ' + page.url(),
            );
          await go('product');
          await page.getByText('Ask the shop in private').click();
          await page
            .getByLabel('Your message')
            .fill('Can I wrap this gift for my sister?');
          await fits();
          await button('Send private question').click();
          await page.getByText(/Sent privately/).waitFor();
          await openInbox('seller');
          await page
            .getByLabel('Your private reply')
            .fill('I can add blue paper for your sister.');
          await page
            .getByLabel('Offer a public answer')
            .selectOption('wrapYes1');
          await fits();
          await button('Reply and suggest public answer').click();
          await page.getByText('Reply sent privately.').waitFor();
          await openInbox('customer');
          await page.getByText(/blue paper/).waitFor();
          await button('Allow these lines').click();
          await page.getByText('Sent for a staff check.').waitFor();
          await openInbox('staff');
          await button('Publish answer').waitFor();
          assert.doesNotMatch(await page.content(), /sister|blue paper/);
          await fits();
          await button('Publish answer').click();
          await page.getByText('Answer approved.').waitFor();
          await go('guest');
          await page.getByText('Can I ask for gift wrapping?').click();
          await page
            .getByText('Yes. Ask the shop about wrapping before you order.')
            .waitFor();
          assert.doesNotMatch(
            await page.content(),
            /sister|blue paper|registered-owner|reviewer/,
          );
          await fits();
          await go('product');
          await page.getByText('Ask the shop in private').click();
          await page.getByLabel('What do you need?').selectOption('custom');
          await page.getByLabel('How many items?').fill('1');
          await page
            .getByLabel('Your message')
            .fill('Can you add a blue line to the cup?');
          await button('Ask for an estimate').click();
          await page.getByText(/Sent privately/).waitFor();
          await openInbox('seller');
          await page
            .getByLabel('Your private reply')
            .fill('We can add a blue line.');
          await page.getByLabel(/Estimated total in NPR/).fill('800');
          await button('Send private reply').click();
          await page.getByText('Reply sent privately.').waitFor();
          assert.equal(await button('Offer a design').count(), 0);
          await go('control');
          await button('Manage Custom work for an order').click();
          await page.getByLabel('Availability').selectOption('on');
          await page.getByLabel('Hours to reply').fill('4');
          await page
            .getByLabel('Reason for change')
            .fill('Try making a matching paid item.');
          await button('Preview change').click();
          await page.getByLabel('Your password').fill('fixture proof');
          await button('Confirm change').click();
          await page.getByText(/Custom work for an order saved/).waitFor();
          const confirmWork = async (
            name: string,
            text: RegExp,
            design?: string,
          ) => {
            await button(name).click();
            if (name === 'Check and link my item')
              await page.getByText(/wait up to 4 hours/).waitFor();
            if (design)
              await page.getByLabel(/Write the full design/).fill(design);
            await page
              .getByRole('region', { name: 'Custom work' })
              .getByRole('checkbox')
              .check();
            await fits();
            await button('Confirm my choice').click();
            await page.getByText(text).waitFor();
          };
          await openInbox('seller');
          await confirmWork(
            'Offer a design',
            /Design sent/,
            'One blue line around the rim.',
          );
          await openInbox('customer');
          assert.ok(await button('Check and link my item').isDisabled());
          await page
            .getByLabel('Choose your paid item')
            .selectOption(String(f.rows[0].id));
          await confirmWork('Check and link my item', /Sent to the shop/);
          await openInbox('seller');
          await confirmWork('Accept and start work', /Work started/);
          await confirmWork(
            'Suggest a design change',
            /Change sent/,
            'Add a flower by the handle.',
          );
          await confirmWork(
            'Withdraw suggested change',
            /Suggested change withdrawn/,
          );
          await confirmWork(
            'Suggest a design change',
            /Change sent/,
            'Two blue lines below the rim.',
          );
          await openInbox('customer');
          await confirmWork('Accept new design', /Both people agreed/);
          await openInbox('seller');
          await confirmWork(
            'Check the finished item',
            /Check the finished item before packing/,
          );
          await confirmWork('Ready for packing', /Quality check saved/);
          await openInbox('customer');
          await page.getByText(/Quality check passed/).waitFor();
          await fits();
          await go('product');
          await page.getByText('Ask the shop in private').click();
          await page.getByLabel('What do you need?').selectOption('bulk');
          await page.getByLabel('How many items?').fill('12');
          await page
            .getByLabel('Your message')
            .fill('Please estimate twelve cups for our tea room.');
          await button('Ask for an estimate').click();
          await page.getByText(/Sent privately/).waitFor();
          await go('control');
          await button('Manage Ask about a product').click();
          await page.getByLabel('Availability').selectOption('off');
          await page
            .getByLabel('Reason for change')
            .fill('Pause questions during the sample review.');
          await button('Preview change').click();
          await fits();
          await button('Confirm change').click();
          await page.getByText(/Ask about a product saved/).waitFor();
          await go('guest');
          await page.getByText('Questions paused').waitFor();
          await openInbox('seller');
          await page
            .getByLabel('Your private reply')
            .fill('This estimate is for the entire group.');
          await page.getByLabel(/Estimated total in NPR/).fill('5500');
          await button('Send private reply').click();
          await page.getByText('Reply sent privately.').waitFor();
          await openInbox('customer');
          await page.getByText(/NPR 5,500/).waitFor();
          await fits();
          await button('Stop sharing').click();
          await page.getByText('The answer stays private.').waitFor();
          assert.deepEqual(errors, []);
        } catch (error) {
          throw new Error(
            'Question fixture at ' +
              width +
              ' on ' +
              page.url() +
              ', ' +
              errors.join(', ') +
              ' ' +
              String(error),
          );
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
