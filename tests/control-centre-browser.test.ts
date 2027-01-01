import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { temporaryScreenshots } from './helpers/temporary-screenshots';
import { nepalDateTimeInput } from '../lib/commission/rates';
import { directoryUpdate, updateNames } from '../lib/control-centre/directory';
import { features, featureKeys } from '../lib/control-centre/features';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { parcelScope } from '../lib/control-centre/parcel-scope';
import { listActiveCategories } from '../lib/db/repositories/products';
import { readControl, showControl } from '../lib/control-centre/access';
import { readBankReminder } from '../lib/sellers/bank-options';
import { sellerAccountMenu } from '../lib/sellers/account-menu';
import {
  fixture,
  state,
  target,
  post,
} from './helpers/cancellation-fulfillment-fixture';

// The production editor, seller control and native fulfilment handler share a disposable
// order. All browser requests are intercepted. No dev server, local store or courier.
void test('edit packing steps and prepare the parcel on phone and desktop', async (t) => {
  const screenshot = await temporaryScreenshots(t);
  const bundle = await build({
    stdin: {
      sourcefile: 'controls.tsx',
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {GiftFinder} from './components/catalog/gift-finder';
      import {ControlCentre} from './components/admin/control-centre';
      import {AccountDashboardLink,AccountDropdown} from './components/layout/account-dropdown';
      import {SellerNavigationView} from './components/seller/seller-navigation';
      import {BankReminder} from './components/seller/bank-reminder';
      import {SellerOrderFulfillmentActions} from './components/seller/order-fulfillment-actions';
      const data=window.fixtureData;
      createRoot(document.querySelector('main')).render(location.pathname==='/seller/menu'?
        <div className="seller-shell"><SellerNavigationView {...data} mode="toolbar" pathname="/seller"
          tradingName="Fixture Shop" canReplyToReviews={true} signOut="/logout" /></div> :
        location.pathname==='/account'?
        (data.dropdown ? <AccountDropdown sellerLink={null} staffLabel={null} signOutPath="/logout"/> : <AccountDashboardLink/>) :
        location.pathname==='/seller/bank-reminder'?
        <><h1>Seller Studio</h1>{data.reminder && <BankReminder stage={data.reminder}/>}</> : location.pathname==='/shop'?
        <GiftFinder guide={data.initial.settings.gifts.rule.gift} today="2026-12-29" categories={[{slug:'cups',nameEn:'Cups',nameNe:'कप'}]} occasions={[{slug:'birthday',nameEn:'Birthday'}]} />:<>
        <h1 className="section-title mb-3">{location.pathname==='/seller'?'Prepare for pickup':'Control Centre'}</h1>
        {location.pathname==='/seller'?
        <SellerOrderFulfillmentActions {...data}/>:<ControlCentre {...data}/>}</>);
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
              'export function useRouter(){return {refresh(){location.reload()}}} export function usePathname(){return location.pathname}',
          }));
        },
      },
    ],
  });
  const styles =
    (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components';",
        ),
        { from: 'app/globals.css' },
      )
    ).css +
    (await readFile('app/admin/workspace.css', 'utf8')) +
    (await readFile('app/admin/redesign.css', 'utf8'));
  const runtime = (await import(
    process.env.PLAYWRIGHT_MODULE || 'playwright'
  )) as typeof import('playwright');
  const browser = await runtime.chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    headless: true,
  });
  try {
    const { operationalSetup } =
      await import('../lib/control-centre/operational-setup');
    for (const width of [375, 768, 1440]) {
      await t.test(
        'settings through pickup at ' + width + ' pixels',
        { timeout: 120000 },
        async () => {
          const f = await fixture();
          try {
            const x = await target(f, 'fulfillment');
            // This scenario shows the setup prompts for two missing records.
            // Standalone runs may include these optional tables. Reproduce
            // their absence just in this fixture, as in the readiness test.
            const prepare = f.db.prepare.bind(f.db);
            f.db.prepare = (sql) =>
              /PRAGMA table_info\((seller_parcel_weights|occasion_discovery)\)/i.test(sql)
                ? prepare('PRAGMA table_info(missing_records)')
                : prepare(sql);
            let actor = String(
              f.sqlite
                .prepare(
                  "SELECT user_id FROM user_roles WHERE role='super_admin' LIMIT 1",
                )
                .get()!.user_id,
            );
            const categories = await listActiveCategories(f.db);
            const category = String(
              f.sqlite
                .prepare(
                  'SELECT p.category_id AS category FROM products p JOIN order_items i ON i.product_id=p.id WHERE i.order_id=? LIMIT 1',
                )
                .get(f.orderId)?.category,
            );
            assert.ok(categories.some((c) => c.id === category));
            const start = await x.api.POST(
              post(x.path, x.body, x.actorId),
              x.context,
            );
            assert.equal(start.status, 200, await start.text());
            const origin = 'http://localhost:3018';
            const menuShop = String(f.rows[0].sellerId);
            const menuOwner = f.sqlite.prepare(`SELECT u.id AS userId,u.auth_subject AS authSubject,s.status
              FROM seller_profiles s JOIN users u ON u.id=s.user_id WHERE s.id=?`).get(menuShop) as
              {userId:string;authSubject:string;status:string};
            const page = await browser.newPage({
              viewport: { width, height: 900 },
              serviceWorkers: 'block',
            });
            page.setDefaultTimeout(12000);
            const errors: string[] = [];
            const pending = new Set<string>();
            page.on('request', (r) => pending.add(r.url()));
            page.on('requestfinished', (r) => pending.delete(r.url()));
            page.on('pageerror', (e) => errors.push(e.message));
            page.on('console', (msg) => {
              if (['warning', 'error'].includes(msg.type()))
                errors.push(msg.text());
            });
            await page.route('**/*', async (route) => {
              try {
                const request = route.request(),
                  url = new URL(request.url());
                if (url.origin !== origin) return route.abort();
                if (url.pathname === '/api/seller/account-menu') return route.fulfill({json:{
                  menu: await sellerAccountMenu(f.db,{...menuOwner,sellerId:menuShop,approvedSeller:true}),
                }});
                if (request.isNavigationRequest()) {
                  const data =
                    url.pathname === '/seller/menu'
                      ? {sellerId:menuShop,menuOwner:await showControl(f.db,'sellerAccountMenu',menuShop)?menuOwner.userId:null}
                      : url.pathname === '/account'
                      ? {dropdown: await showControl(f.db, 'accountDropdown')}
                      : url.pathname === '/seller/bank-reminder'
                      ? {reminder: await readBankReminder(f.db,String(f.rows[0].sellerId),Date.now(),
                          url.searchParams.has('sold') ? 'sale' : 'registration')}
                      : url.pathname === '/seller'
                      ? {
                          orderId: f.orderId,
                          actorId: x.actorId,
                          checklist: (
                            await readControl(
                              f.db,
                              'packing',
                              String(f.rows[0].sellerId),
                            )
                          ).checklist,
                          packingScope: (
                            await parcelScope(
                              f.db,
                              f.orderId,
                              String(f.rows[0].sellerId),
                              (
                                await readControl(
                                  f.db,
                                  'packing',
                                  String(f.rows[0].sellerId),
                                )
                              ).setting.rule,
                            )
                          ).scope,
                          items: f.sqlite
                            .prepare(
                              'SELECT id,quantity,product_name_snapshot AS productName,fulfillment_status AS fulfillmentStatus FROM order_items WHERE order_id=?',
                            )
                            .all(f.orderId),
                        }
                      : {
                          actor,
                          categories,
                          initialUpdate: directoryUpdate(
                            url.searchParams.get('update'),
                          ),
                          showSetup: url.searchParams.get('view') === 'setup',
                          showUsage: url.searchParams.get('view') === 'usage',
                          showDirectory: url.searchParams.get('view') === 'settings',
                          proofStatus: 'local',
                          setup: await operationalSetup(f.db, {
                            HASTABAZAAR_RUNTIME_ENV: 'local_staging',
                          }),
                          initial: await controlPanel(f.db),
                        };
                  return route.fulfill({
                    contentType: 'text/html; charset=utf-8',
                    body: `<!DOCTYPE html>
              <title>Order controls</title><meta name="viewport" content="width=device-width, initial-scale=1">
              <link rel="stylesheet" href="/styles.css"><div class="admin-shell" style="display:block">
              <main class="admin-workspace" style="margin:auto;max-width:980px;padding:16px"></main></div>
              <script>window.fixtureData=${JSON.stringify(data)}</script><script type="module" src="/entry.js"></script>`,
                  });
                }
                if (url.pathname === '/entry.js')
                  return route.fulfill({
                    contentType: 'text/javascript',
                    body: bundle.outputFiles[0].text,
                  });
                if (url.pathname === '/styles.css')
                  return route.fulfill({
                    contentType: 'text/css',
                    body: styles,
                  });
                if (url.pathname.endsWith('.woff2'))
                  return route.fulfill({
                    contentType: 'font/woff2',
                    body: await readFile(
                      'components/admin/fonts/' + url.pathname.split('/').pop(),
                    ),
                  });
                if (url.pathname === '/api/admin/control-centre') {
                  assert.equal(request.headers()['x-hastabazaar-actor'], actor);
                  const { password, expectsReview, ...input } =
                    request.postDataJSON();
                  if (input.key === 'upgradeReview')
                    assert.equal(password, 'fixture proof');
                  await saveControl(
                    f.db,
                    actor,
                    input,
                    Date.now(),
                    [],
                    expectsReview,
                  );
                  return route.fulfill({ json: await controlPanel(f.db) });
                }
                if (url.pathname === x.path) {
                  const response = await x.api.POST(
                    post(x.path, request.postDataJSON(), x.actorId),
                    x.context,
                  );
                  return route.fulfill({
                    status: response.status,
                    contentType: 'application/json',
                    body: await response.text(),
                  });
                }
                return route.fulfill({ status: 204 });
              } catch (e) {
                errors.push(String(e));
                return route.fulfill({
                  status: 500,
                  json: { error: String(e) },
                });
              }
            });
            const fit = async () =>
              assert.ok(
                await page.evaluate(
                  () =>
                    document.documentElement.scrollWidth <= innerWidth &&
                    [...document.querySelectorAll('dialog')].every(
                      (el) => el.scrollWidth <= el.clientWidth + 1,
                    ),
                ),
              );
            const button = (name: string) =>
              page.getByRole('button', { name, exact: true });
            await page.goto(origin + '/account');
            await button('Account').click();
            assert.equal(await page.getByRole('menuitem', {name: 'My orders'}).getAttribute('href'), '/account/orders');
            await page.keyboard.press('Escape');
            await page.goto(origin + '/admin/control-centre', {
              waitUntil: 'commit',
            });
            await page.waitForLoadState('domcontentloaded').catch((e) => {
              throw Error(
                String(e) +
                  ' ' +
                  JSON.stringify({ pending: [...pending], errors }),
              );
            });
            assert.deepEqual(errors, []);
            assert.equal(await page.title(), 'Order controls');
            assert.equal(page.url(), origin + '/admin/control-centre');
            const packingButton = button('Manage Seller packing checklist');
            for (const feature of ['Shop activity', 'Gift discovery reports']) {
              const card = page.locator('article').filter({
                has: button('Manage ' + feature),
              });
              await card.getByText('Check setup', { exact: true }).waitFor();
              const link = card.getByRole('link', {
                name: 'Check analytics and retention',
              });
              assert.equal(
                await link.getAttribute('href'),
                '/admin/business-settings?setting=first_party_analytics_policy',
              );
            }
            const packingDialog = page.getByRole('dialog', {
              name: 'Seller packing checklist',
            });
            for (const dismiss of ['Escape', 'Close', 'Cancel']) {
              await packingButton.press('Enter');
              await packingDialog.waitFor();
              if (dismiss === 'Escape') await page.keyboard.press('Escape');
              else await button(dismiss).press('Enter');
              await packingDialog.waitFor({ state: 'hidden' });
              assert.ok(
                await packingButton.evaluate(
                  (el) => el === document.activeElement,
                ),
                dismiss + ' should return focus to Manage',
              );
            }
            await fit();
            await button('Manage Shop filters and counts').press('Enter');
            const editor = page.getByRole('dialog');
            const disabledReason = async (
              action: ReturnType<typeof button>,
              hint: string,
            ) => {
              assert.ok(await action.isDisabled());
              const note = await action.getAttribute('aria-describedby');
              assert.ok(note);
              const message = editor.locator('[id="' + note + '"]');
              assert.ok(await message.isVisible());
              assert.ok((await message.innerText()).includes(hint));
              return note;
            };
            const focused = async (control: ReturnType<typeof button>) =>
              assert.ok(await control.evaluate((el) => el === document.activeElement));
            const up = editor.getByRole('button', { name: /^Move .* up$/ });
            const down = editor.getByRole('button', { name: /^Move .* down$/ });
            await disabledReason(up.first(), 'already first');
            await disabledReason(down.last(), 'already last');
            const original = await up.first().getAttribute('aria-label');
            await up.nth(1).press('Enter');
            await focused(down.first());
            await disabledReason(up.first(), 'already first');
            assert.equal(await up.nth(1).getAttribute('aria-label'), original);
            assert.equal(await up.nth(1).getAttribute('aria-describedby'), null);
            await page.keyboard.press('Enter');
            await focused(down.nth(1));
            assert.equal(await up.first().getAttribute('aria-label'), original);
            await down.nth((await down.count()) - 2).press('Space');
            await focused(up.last());
            await disabledReason(down.last(), 'already last');
            await fit();
            await editor.getByRole('button', { name: 'Cancel' }).click();
            await button('Manage Packing reminders').press('Enter');
            const holiday = editor.getByLabel('Holiday date');
            const addHoliday = editor.getByRole('button', { name: 'Add holiday' });
            const holidayReason = async (hint: string) =>
              assert.equal(
                await holiday.getAttribute('aria-describedby'),
                await disabledReason(addHoliday, hint),
              );
            await holidayReason('Choose a date first.');
            await holiday.fill('2030-03-10');
            await addHoliday.press('Enter');
            await focused(holiday);
            await holiday.fill('2030-03-10');
            await holidayReason('already a holiday');
            if (width === 375) {
              for (let day = 1; day <= 49; day++) {
                const date = new Date(Date.UTC(2030, 0, day));
                await holiday.fill(date.toISOString().slice(0, 10));
                await addHoliday.press('Enter');
              }
              await holidayReason('You have 50 holidays.');
              await holiday.fill('2030-12-31');
              await holidayReason('Remove a date before adding another.');
              // The layout width of a 360px screen at 200% browser zoom.
              await page.setViewportSize({ width: 180, height: 410 });
              await fit();
              await page.setViewportSize({ width, height: 900 });
              await button('Remove 2030-01-01').press('Space');
              await focused(holiday);
              assert.ok(await addHoliday.isEnabled());
              assert.equal(await holiday.getAttribute('aria-describedby'), null);
              assert.equal(await addHoliday.getAttribute('aria-describedby'), null);
              await addHoliday.press('Enter');
              await holidayReason('You have 50 holidays.');
              assert.ok(await button('Remove 2030-12-31').isVisible());
            }
            await fit();
            await editor.getByRole('button', { name: 'Cancel' }).click();
            await button('Manage Packing reminders').press('Enter');
            assert.equal(await editor.getByRole('button', { name: 'Remove 2030-03-10' }).count(), 0);
            await page.keyboard.press('Escape');
            await button('Usage and costs').click();
            assert.equal(new URL(page.url()).searchParams.get('view'), 'usage');
            await page.reload();
            const usage = page.getByRole('region', { name: 'Usage and costs' });
            await usage
              .getByText('Open orders', { exact: true })
              .first()
              .waitFor();
            await usage.getByText('Delivery budget and spending').waitFor();
            assert.equal(
              await usage
                .getByRole('link', { name: 'Open warehouse bills' })
                .getAttribute('href'),
              '/admin/orders/inventory#report',
            );
            await fit();
            await usage.scrollIntoViewIfNeeded();
            await page.screenshot({
              path: screenshot('hb-release-usage', width),
              fullPage: true,
            });
            await page.getByLabel('Search settings').fill('Storage charges');
            assert.equal(await usage.getByRole('article').count(), 1);
            await button('Manage Warehouse bills').click();
            const fee = page.getByLabel('Storage fee per lot (Rs)');
            await fee.fill('120.25');
            await button('Use original defaults').click();
            assert.equal(await fee.inputValue(), '0');
            await page.keyboard.press('Escape');
            await button('Features').click();
            assert.equal(new URL(page.url()).searchParams.has('view'), false);
            const updates = page.getByLabel('Filter by update');
            for (const number of Object.keys(updateNames)) {
              await updates.selectOption(number);
              const expected = featureKeys.filter(
                (key) => features[key].update === Number(number),
              );
              assert.deepEqual(
                await page
                  .locator('article button[aria-label^="Manage "]')
                  .evaluateAll((buttons) =>
                    buttons
                      .map((b) => b.getAttribute('aria-label') ?? '')
                      .sort((a, b) => a.localeCompare(b, 'en')),
                  ),
                expected
                  .map((key) => 'Manage ' + features[key].name)
                  .sort((a, b) => a.localeCompare(b, 'en')),
              );
              assert.equal(
                new URL(page.url()).searchParams.get('update'),
                number,
              );
            }
            await updates.selectOption('6');
            await page.reload();
            await button('Manage Ask staff for listing help').waitFor();
            assert.equal(await updates.inputValue(), '6');
            await page
              .getByRole('link', { name: 'Daily limit per shop' })
              .count()
              .then((n) => assert.equal(n, 0));
            await page
              .locator('summary')
              .filter({ hasText: 'AI & assistance' })
              .click();
            await page
              .getByRole('link', { name: 'Daily limit per shop' })
              .waitFor();
            await fit();
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({
              path: screenshot('hb-update-review', width),
            });
            await page.getByLabel('Feature status').selectOption('attention');
            assert.equal(
              await button('Manage Ask staff for listing help').count(),
              0,
            );
            await fit();
            await updates.selectOption('3');
            const assistance = page.locator('article').filter({
              has: button('Manage Staff help with registered shop activation'),
            });
            await assistance.getByText('Blocked', { exact: true }).waitFor();
            await assistance
              .getByRole('button', { name: 'Check Registered shop activation' })
              .click();
            await page
              .getByRole('dialog', { name: 'Registered shop activation' })
              .waitFor();
            await page.keyboard.press('Escape');
            await button('Check setup').click();
            const setup = page.getByRole('region', { name: 'Setup checks' });
            await setup.waitFor();
            assert.equal(new URL(page.url()).searchParams.get('view'), 'setup');
            assert.equal(new URL(page.url()).searchParams.has('update'), false);
            await page.goto(origin + '/admin/control-centre?view=setup');
            await setup.waitFor();
            assert.equal(
              await button('Check setup').getAttribute('aria-pressed'),
              'true',
            );
            await setup
              .getByRole('heading', { name: 'Check setup before you start' })
              .waitFor();
            assert.equal(
              await page
                .locator(
                  'nextjs-portal, vite-error-overlay, [data-nextjs-dialog-overlay]',
                )
                .count(),
              0,
            );
            const groups = setup.locator('summary');
            assert.equal(await groups.count(), 7);
            await groups.first().focus();
            await page.keyboard.press('Enter');
            await setup
              .getByRole('link', { name: 'Review seller requests' })
              .waitFor();
            assert.equal(
              await setup
                .getByRole('link', { name: 'Review seller requests' })
                .getAttribute('href'),
              '/admin/sellers#seller-conversions',
            );
            await fit();
            await page.screenshot({
              path: screenshot('hb-setup-reviewed', width),
            });
            for (let index = 1; index < 7; index++)
              await groups.nth(index).click();
            await setup
              .getByText(/Set up an open site and bin/)
              .first()
              .waitFor();
            await setup
              .getByText(/Set up a funded loyalty programme/)
              .waitFor();
            assert.equal(
              await setup
                .getByRole('link', { name: 'Print and scan a sample' })
                .getAttribute('href'),
              '/admin/orders/inventory#station',
            );
            await setup
              .getByText(/The review points ledger is missing/)
              .waitFor();
            await setup.getByText(/set up protected storage/).waitFor();
            await setup.getByText(/Practice workspace/).waitFor();
            await setup
              .getByText(/Fee payments need a live workspace/)
              .waitFor();
            assert.equal(
              await setup.getByRole('button', { name: /^Manage / }).count(),
              17,
            );
            assert.equal(
              await setup
                .getByRole('link', { name: 'Manage sites and bins' })
                .getAttribute('href'),
              '/admin/orders/custody#locations',
            );
            assert.equal(
              await setup
                .getByRole('link', { name: 'Edit gift seasons' })
                .getAttribute('href'),
              '/admin/catalog?view=occasions#gift-seasons',
            );
            assert.equal(
              await setup
                .getByRole('link', { name: 'Check documents' })
                .getAttribute('href'),
              '/admin/proof-maintenance',
            );
            assert.equal(
              await setup
                .getByRole('link', { name: 'Stock and equipment checks' })
                .getAttribute('href'),
              '/admin/orders/inventory',
            );
            await fit();
            await page.screenshot({
              path: screenshot('hb-check-setup', width),
              fullPage: true,
            });
            for (const name of [
              'Protect older documents',
              'Registered shop activation',
              'Parcel storage',
              'Record a pickup receipt',
              'Warehouse stock',
              'Send parcels together',
            ]) {
              await setup
                .getByRole('button', { name: 'Manage ' + name, exact: true })
                .click();
              await page.getByLabel('Availability').selectOption('on');
              await page
                .getByLabel('Reason for change')
                .fill('Check the current local setup.');
              await button('Preview change').click();
              const dialog = page.getByRole('dialog');
              await dialog.getByText(/Complete the setup above/).waitFor();
              if (name === 'Protect older documents')
                await dialog
                  .getByText(/You can check and approve each copy yourself/)
                  .waitFor();
              assert.equal(
                await dialog
                  .getByRole('button', {
                    name: /Confirm change|Send for approval/,
                  })
                  .isDisabled(),
                true,
              );
              assert.equal(await dialog.getByLabel('Your password').count(), 0);
              if (name === 'Warehouse stock')
                await page.screenshot({
                  path: screenshot('hb-blocked-inventory', width),
                });
              await fit();
              await page.keyboard.press('Escape');
              await dialog.waitFor({ state: 'hidden' });
            }
            await button('Manage Points for verified reviews').click();
            await page.getByLabel('Availability').selectOption('on');
            await page.getByLabel('Points for one review').fill('5');
            await page.getByLabel('Total points per Nepal day').fill('10');
            await page.getByLabel('Total points for the offer').fill('100');
            await page
              .getByLabel('Start earning points')
              .fill('2027-03-10T10:00');
            await page
              .getByLabel('Stop earning points')
              .fill('2027-03-15T10:00');
            await page
              .getByLabel('Reason for change')
              .fill('Review a synthetic programme.');
            await button('Preview change').click();
            await page.getByText(/5 points per review/).waitFor();
            await page
              .getByText(/Add the review points ledger before saving/)
              .waitFor();
            assert.equal(
              await page
                .getByRole('dialog')
                .getByRole('button', {
                  name: /Confirm change|Send for approval/,
                })
                .isDisabled(),
              true,
            );
            await fit();
            await button('Close').click();
            await button('Features').click();
            assert.equal(new URL(page.url()).searchParams.has('view'), false);
            await page.screenshot({
              path: screenshot('hb-centre', width),
            });
            for (const [label, expected] of [
              ['Hand work to a teammate', /Only staff who can already open/],
              ['Account safety shortcuts', /Only the links in My account/],
              [
                'Set up two-step sign-in',
                /Required sign-in checks and recovery/,
              ],
              ['Check product facts', /Who uses this · Super Admin/],
              [
                'Staff help with registered shop activation',
                /Shop settings affected · 0 of [1-9]/,
              ],
            ] as const) {
              await button('Manage ' + label).click();
              const dialog = page.getByRole('dialog', {
                name: label,
                exact: true,
              });
              await dialog.getByLabel('Availability').selectOption('paused');
              await dialog
                .getByLabel('Reason for change')
                .fill('Check who this affects.');
              await button('Preview change').click();
              await dialog.getByText(expected).waitFor();
              assert.doesNotMatch(
                await dialog.innerText(),
                /everyone who visits/,
              );
              await fit();
              await page.keyboard.press('Escape');
              await dialog.waitFor({ state: 'hidden' });
            }
            await updates.selectOption('14');
            await page.getByRole('region',{name:'Website speed'}).waitFor();
            await button('Manage Website performance').click();
            const speedDialog=page.getByRole('dialog',{name:'Website performance',exact:true});
            await speedDialog.getByLabel('Photo quality').fill('78');
            await speedDialog.getByLabel('Prepare older product photos').check();
            await speedDialog.getByLabel('Photos per check').fill('3');
            await fit();
            if(process.env.HB_TODAY_SCREENSHOTS)await page.screenshot({path:process.env.HB_TODAY_SCREENSHOTS+'/speed-'+width+'.png'});
            await speedDialog.getByLabel('Reason for change').fill('Prepare smaller photos in the test shop.');
            await button('Preview change').click();
            await speedDialog.getByText(/WebP quality 78/).first().waitFor();
            await button('Confirm change').click();
            await speedDialog.waitFor({state:'hidden'});
            const speed=(await readControl(f.db,'websitePerformance')).setting.rule.speed;
            assert.equal(speed?.quality,78);
            assert.equal(speed?.batch,3);
            await button('Manage Seller Studio account menu').click();
            const menuEditor = page.getByRole('dialog',{name:'Seller Studio account menu',exact:true});
            await menuEditor.getByRole('checkbox',{name:'Browse products',exact:true}).uncheck();
            await menuEditor.getByRole('checkbox',{name:'Help & support',exact:true}).uncheck();
            await menuEditor.getByLabel('Reason for change').fill('Keep the shop menu short.');
            await fit();
            await button('Preview change').click();
            await button('Confirm change').click();
            await menuEditor.waitFor({state:'hidden'});
            assert.equal((await readControl(f.db,'sellerAccountMenu')).setting.rule.sellerMenu?.includes('help'),false);
            for (const [label,key] of [
              ['Account dropdown','accountDropdown'],
              ['Bank details at registration','earlyBankDetails'],
              ['Bank reminders','bankReminders'],
              ['Remove a bank document','bankProofRemoval'],
            ] as const) {
              await button('Manage '+label).click();
              const dialog=page.getByRole('dialog',{name:label,exact:true});
              if(key==='bankReminders')await dialog.getByLabel('Start bank reminders').selectOption('sale');
              else await dialog.getByLabel('Availability').selectOption('paused');
              await dialog.getByLabel('Reason for change').fill('Check Update 14 settings on this screen.');
              await fit();
              await button('Preview change').click();
              if(key==='bankReminders')await dialog.getByText(/After the first sale/).first().waitFor();
              await button('Confirm change').click();
              await dialog.waitFor({state:'hidden'});
              const control=await readControl(f.db,key);
              if(key==='bankReminders')assert.equal(control.setting.rule.bankReminderTime,'sale');
              else assert.equal(control.enabled,false);
            }
            await updates.selectOption('');
            for (const mode of ['paused', 'on'] as const) {
              const label = 'Remove submitted registration files';
              await button('Manage ' + label).click();
              const dialog = page.getByRole('dialog', { name: label, exact: true });
              await dialog.getByLabel('Availability').selectOption(mode);
              await dialog.getByLabel('Reason for change').fill('Test applicant access to pending documents.');
              await button('Preview change').click();
              await dialog.getByText(/Verified files and bank records stay locked/).waitFor();
              await fit();
              await button('Confirm change').click();
              await page.getByText(label + ' saved.', { exact: false }).waitFor();
              await dialog.waitFor({ state: 'hidden' });
              assert.equal((await readControl(f.db, 'registrationWithdrawal')).enabled, mode === 'on');
            }
            await button('Check a shop').click();
            await page.getByLabel('Choose a shop').selectOption({ index: 1 });
            await page
              .getByText(/^Allowed for /)
              .first()
              .waitFor();
            await fit();
            await button('Preview').click();
            await page
              .getByRole('article')
              .filter({
                has: page.getByRole('heading', { name: 'Gift seasons' }),
              })
              .getByText(/check gift season records/)
              .waitFor();
            await page.getByLabel('Preview as').selectOption('Super Admin');
            await page
              .getByText('Private seller documents', { exact: true })
              .waitFor();
            await fit();
            await page.getByLabel('Preview as').selectOption('Seller');
            await page.getByLabel('Preview shop').selectOption({ index: 1 });
            await page
              .getByRole('heading', {
                name: 'Record a pickup receipt',
                exact: true,
              })
              .waitFor();
            assert.equal(
              await page
                .getByText('Private seller documents', { exact: true })
                .count(),
              0,
            );
            await fit();
            await button('Scheduled').click();
            await page.getByLabel('Changes on this date').fill('2030-01-02');
            await page
              .getByText('No matching changes are scheduled.')
              .waitFor();
            await fit();
            await button('Emergency').click();
            await button('Review pause for New orders').click();
            assert.equal(await page.getByLabel('Availability').count(), 0);
            await page
              .getByLabel('Reason for change')
              .fill('Delivery is on hold');
            await button('Preview change').click();
            await page.getByText('Paused', { exact: true }).first().waitFor();
            await fit();
            await button('Back').click();
            await button('Cancel').click();
            assert.equal((await readControl(f.db, 'orders')).enabled, true);
            await button('Features').click();
            await updates.selectOption('11');
            await button('All settings').click();
            await page.reload();
            assert.equal(await updates.inputValue(), '11');
            await page.getByText('Settings by area').waitFor();
            const rateLink = page.getByRole('link', { name: 'Delivery charges', exact: true });
            for (const term of ['additional shop', 'ढुवानी शुल्क']) {
              await page.getByLabel('Search settings').fill(term);
              await rateLink.waitFor();
              assert.equal(await rateLink.getAttribute('href'), '/admin/delivery-rates');
              await fit();
            }
            await updates.selectOption('4');
            assert.equal(await rateLink.count(), 0);
            await updates.selectOption('');
            if (width === 375) {
              // A long name and the "Check setup" badge must fit together
              // even when the reader doubles the text size on a phone.
              await page.getByLabel('Search settings').fill('');
              const groups = page.locator('details');
              await groups.first().waitFor();
              const textSize = await page.addStyleTag({ content: 'html { font-size: 200% !important }' });
              try {
                await groups.evaluateAll(items => items.forEach(item => { (item as HTMLDetailsElement).open = true; }));
                assert.equal(await page.locator('details button').count(), featureKeys.length);
                assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), '32px');
                await fit();
                assert.equal(await page.locator('details button').evaluateAll(items =>
                  items.every(item => item.scrollWidth <= item.clientWidth + 1)), true);
              } finally {
                await textSize.evaluate(el => el.parentNode?.removeChild(el));
              }
            }
            await page.getByLabel('Search settings').fill('Find a gift');
            await page.getByRole('button', { name: /Find a gift/ }).click();
            await page.getByRole('dialog', { name: 'Find a gift' }).waitFor();
            assert.equal(
              await page.getByLabel('Nepali name').inputValue(),
              'उपहार खोज्नुहोस्',
            );
            await page.getByLabel('Quick budgets in rupees').fill('750, 1500');
            await page
              .getByLabel('Suggest ready items within this many days')
              .fill('3');
            await page
              .getByLabel('Reason for change')
              .fill('Guide buyers to small gifts');
            await button('Preview change').click();
            assert.match(
              await page.getByRole('dialog').innerText(),
              /Up to Rs 750, 1500/,
            );
            await button('Confirm change').click();
            await page
              .getByText('Find a gift saved.', { exact: false })
              .waitFor();
            await button('Features').click();
            await page.getByLabel('Search settings').fill('automatic pickup');
            await page
              .getByRole('link', { name: 'Couriers and automatic pickup' })
              .waitFor();
            await page.getByLabel('Search settings').fill('packing');
            await button('Favourite Seller packing checklist').click();
            await button('Favourites').click();
            await button('Manage Seller packing checklist').click();
            await page.getByLabel('Availability').selectOption('on');
            await page
              .getByLabel('Packing steps')
              .fill('Check each colour\nWrap the vase');
            await page
              .getByText('Extra steps by category', { exact: false })
              .click();
            await button('Add an extra step').click();
            await page.getByLabel('Applies to').selectOption(category);
            await page.getByLabel('What to check').fill('Protect the rim');
            await button('Add an extra step').click();
            await page
              .getByLabel('What to check')
              .last()
              .fill('Use a paper ribbon');
            await page.getByLabel('Optional for the seller').last().check();
            await fit();
            await page
              .getByLabel('Reason for change')
              .fill('Check delicate items');
            await button('Preview change').click();
            await page.getByText('Wrap the vase', { exact: true }).waitFor();
            await page
              .getByText(/Orders being packed in those shops · 1/)
              .waitFor();
            await fit();
            await page.screenshot({
              path: screenshot('hb-preview', width),
            });
            await button('Confirm change').click();
            await page
              .getByText('Seller packing checklist saved.', { exact: false })
              .waitFor();
            await button('Recent').click();
            await button('Manage Seller packing checklist').click();
            await page.getByLabel('Packing steps').fill('Temporary edit');
            await page.getByText('Reuse a saved choice').click();
            await button('Use this choice').first().click();
            assert.equal(
              await page.getByLabel('Packing steps').inputValue(),
              'Check each colour\nWrap the vase',
            );
            assert.equal(
              await page.getByLabel('Reason for change').inputValue(),
              '',
            );
            await page.keyboard.press('Escape');
            await button('Manage Seller packing checklist').waitFor();
            assert.equal(await button('Manage New orders').count(), 0);
            await button('History').click();
            await page.getByText('Check delicate items').waitFor();
            const compare = async (name: string) => {
              const entry = page.getByRole('article').filter({
                has: page.getByRole('heading', { name, exact: true }),
              });
              await entry
                .getByText('Compare settings', { exact: true })
                .click();
              return entry;
            };
            const packingHistory = await compare('Seller packing checklist');
            assert.match(
              (await packingHistory.innerText()).replace(/\s+/g, ' '),
              /Match each item.*Check each colour.*Wrap the vase.*Protect the rim · Required.*Use a paper ribbon · Optional/,
            );
            const giftHistory = await compare('Find a gift');
            assert.match(
              (await giftHistory.innerText()).replace(/\s+/g, ' '),
              /Before.*Up to Rs 500, 1500, 3000.*within 7 days.*After.*Up to Rs 750, 1500.*within 3 days/,
            );
            await fit();
            await giftHistory
              .getByRole('button', { name: 'Review previous settings' })
              .click();
            assert.equal(
              await page.getByLabel('Quick budgets in rupees').inputValue(),
              '500, 1500, 3000',
            );
            await button('Cancel').click();
            await button('Features').click();
            for (const [key, label] of [
              ['sizeFilters', 'Shop by size'],
              ['sizeChartImages', 'Size chart photos'],
            ] as const) {
              await button('Manage ' + label).click();
              await page.getByLabel('Availability').selectOption('off');
              await page
                .getByLabel('Reason for change')
                .fill('Check sizes for this season');
              await button('Preview change').click();
              await fit();
              await button('Confirm change').click();
              await page
                .getByText(label + ' saved.', { exact: false })
                .waitFor();
              assert.equal(
                (await readControl(f.db, key, String(f.rows[0].sellerId)))
                  .enabled,
                false,
              );
            }
            await button('Manage Remove private drafts').click();
            const days = page.getByLabel('Days to show recently removed drafts');
            const when = page.getByLabel('Start time in Nepal');
            await days.fill('45');
            await when.fill(nepalDateTimeInput(Date.now() + 86400000));
            await page.getByLabel('Reason for change').fill('Try a longer window');
            await button('Preview change').click();
            await button('Confirm change').click();
            await page.getByText(/Remove private drafts scheduled for/).waitFor();
            await button('Manage Remove private drafts').click();
            await button('Keep current settings and cancel schedule').click();
            await button('Preview change').click();
            await button('Confirm change').click();
            await page.getByText(/Remove private drafts saved/).waitFor();
            await button('History').click();
            await page.getByText(/Cancelled before/).waitFor();
            const cancelled = page.getByRole('article').filter({
              has: button('Review cancelled choice'),
            });
            assert.match(await cancelled.innerText(), /Recently removed for 45 days/);
            await fit();
            await button('Review cancelled choice').click();
            assert.equal(await days.inputValue(), '45');
            assert.equal(await when.inputValue(), '');
            assert.equal(await page.getByLabel('Reason for change').inputValue(), '');
            await button('Cancel').click();
            const drafts = await readControl(f.db, 'draftRemoval');
            assert.equal(drafts.setting.planned, null);
            assert.equal(drafts.setting.rule.recoveryDays, 30);
            const second = String(
              f.sqlite
                .prepare(
                  "SELECT id FROM users WHERE id<>? AND status='active' ORDER BY id LIMIT 1",
                )
                .get(actor)!.id,
            );
            f.sqlite
              .prepare(
                "INSERT OR IGNORE INTO user_roles(user_id,role,assigned_at) VALUES(?,'super_admin',1)",
              )
              .run(second);
            await page.reload();
            await button('Manage Registered seller readiness review').click();
            const shop = (await controlPanel(f.db)).shops.find(
              (s) => s.id === String(f.rows[0].sellerId),
            );
            assert.ok(shop);
            await page.getByLabel('Availability').selectOption('selected');
            await page
              .getByRole('checkbox', { name: shop.name, exact: true })
              .check();
            await page.getByLabel('Reason for change').fill('Check readiness');
            await button('Preview change').click();
            await page.getByLabel('Your password').fill('fixture proof');
            await button('Send for approval').click();
            await button('Check pending changes · 1').click();
            const decision = page.getByRole('combobox', {
              name: 'Decision',
              exact: true,
            });
            assert.equal(await decision.inputValue(), '');
            await decision.selectOption('withdraw');
            await button('Withdraw request').waitFor();
            await decision.selectOption('approve');
            await button('Approve change').waitFor();
            await fit();
            assert.equal(
              (await readControl(f.db, 'upgradeReview', shop.id)).enabled,
              false,
            );
            actor = second;
            await page.reload();
            await button('Approvals').click();
            await page.getByText(/Shop settings affected · 1 of /).waitFor();
            await page
              .getByRole('article')
              .getByText(shop.name, { exact: true })
              .waitFor();
            await page
              .getByRole('combobox', { name: 'Decision', exact: true })
              .selectOption('approve');
            await page
              .getByLabel('Reason for this decision')
              .fill('Checked existing data');
            await page.getByLabel('Your password').fill('fixture proof');
            await fit();
            await button('Approve change').click();
            await page
              .getByText(
                'Registered seller readiness review approved and saved.',
              )
              .waitFor();
            assert.equal(
              (await readControl(f.db, 'upgradeReview', shop.id)).enabled,
              true,
            );
            assert.equal(
              (await readControl(f.db, 'upgradeReview')).enabled,
              false,
            );
            await button('History').click();
            await page.getByLabel('Search changes').fill('Check readiness');
            await page.getByText(/^Requested by /).first().waitFor();
            await page.getByText(/^Approved by /).first().waitFor();
            await page.getByText(/Checked existing data/).first().waitFor();
            const approvalHistory = await compare(
              'Registered seller readiness review',
            );
            await approvalHistory
              .getByText(shop.name, { exact: true })
              .waitFor();
            await fit();
            await page.goto(origin + '/seller', { waitUntil: 'commit' });
            const ready = button('Mark ready for pickup');
            await ready.waitFor();
            assert.equal(await ready.isDisabled(), true);
            await page.getByLabel('Check each colour').check();
            assert.equal(await ready.isDisabled(), true);
            await page.getByLabel('Wrap the vase').check();
            assert.equal(await ready.isDisabled(), true);
            await page.getByLabel('Protect the rim').check();
            assert.equal(await ready.isEnabled(), true);
            assert.equal(
              await page.getByLabel('Use a paper ribbon').isChecked(),
              false,
            );
            if (width > 400)
              await page.getByLabel('Use a paper ribbon').check();
            await fit();
            await page.screenshot({
              path: screenshot('hb-pack', width),
            });
            const result = page.waitForResponse((r) =>
              r.url().endsWith(x.path),
            );
            // A successful seller action refreshes its server snapshot. Wait for
            // that navigation before leaving the order for the gift guide.
            const refreshed = page.waitForEvent(
              'framenavigated',
              (frame) =>
                frame === page.mainFrame() &&
                frame.url() === origin + '/seller',
            );
            await ready.click();
            assert.equal((await result).status(), 200);
            await refreshed;
            await page.waitForLoadState('domcontentloaded');
            await page
              .getByRole('heading', { name: 'Prepare for pickup' })
              .waitFor();
            assert.equal(await ready.count(), 0);
            assert.equal(
              f.sqlite
                .prepare(
                  "SELECT count(*) AS n FROM order_items WHERE order_id=? AND fulfillment_status='ready_for_pickup'",
                )
                .get(f.orderId)!.n,
              f.rows.length,
            );
            assert.deepEqual(errors, []);
            await page.goto(origin + '/shop');
            await page.getByText('Find a gift', { exact: true }).click();
            await page.getByLabel('Who is it for?').selectOption('friend');
            await page.getByLabel('What do they like?').selectOption('cups');
            await page
              .getByLabel('What’s the occasion?')
              .selectOption('birthday');
            await button('Up to Rs 750').click();
            assert.equal(
              await page.getByPlaceholder('For example, 1500').inputValue(),
              '750',
            );
            await button('Up to Rs 1,500').click();
            await page.getByLabel('When do you need it?').fill('2027-01-04');
            assert.equal(
              await page.getByLabel('Ready to dispatch only').isChecked(),
              false,
            );
            await page.getByLabel('When do you need it?').fill('2026-12-31');
            assert.equal(
              await page.getByLabel('Ready to dispatch only').isChecked(),
              true,
            );
            await fit();
            await page.screenshot({
              path: screenshot('hb-gifts', width),
            });
            await button('Show gifts').click();
            await page.waitForURL(/maxPrice=1500/);
            assert.deepEqual(
              Object.fromEntries(new URL(page.url()).searchParams),
              {
                category: 'cups',
                occasion: 'birthday',
                maxPrice: '1500',
                ready: '1',
              },
            );
            assert.deepEqual(errors, []);
            // Keep the exact rule saved through the Super Admin dialog above.
            await page.goto(origin + '/account');
            const direct = page.getByRole('link', {name: width < 1024 ? 'My account' : 'Account', exact: true});
            assert.equal(await direct.getAttribute('href'), '/account');
            assert.equal(await button('Account').count(), 0);
            await page.goto(origin+'/seller/bank-reminder');
            await page.getByRole('heading',{name:'Seller Studio'}).waitFor();
            const addBank=page.getByRole('link',{name:'Add bank details'});
            assert.equal(await addBank.count(),0);
            await page.goto(origin+'/seller/bank-reminder?sold');
            await page.getByRole('heading',{name:'You’ve made a sale'}).waitFor();
            assert.equal(await addBank.getAttribute('href'),'/seller/finance#bank-details');
            await page.goto(origin+'/seller/menu');
            await button('Seller account menu').click();
            const sellerMenu = page.getByRole('dialog',{name:'Seller account menu'});
            await sellerMenu.getByRole('link',{name:'Switch to shopping'}).waitFor();
            assert.equal(await sellerMenu.getByRole('link',{name:/Browse products|Help & support/}).count(),0);
            await sellerMenu.getByRole('link',{name:'Account security'}).waitFor();
            await sellerMenu.getByRole('button',{name:'Sign out'}).waitFor();
            await fit();
            assert.deepEqual(errors,[]);
            await page.close();
          } finally {
            state.db = null;
            f.dispose();
          }
        },
      );
    }
  } finally {
    await browser.close();
  }
});
