import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { hashOpaqueToken } from '../lib/cart/session';
import { resolveSplitAddress, splitAddressChoices } from '../lib/cart/split-checkout';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import { checkoutPath, checkoutRequestScope } from '../lib/cart/checkout-scope';
import { addOfferCartLine } from '../lib/cart/offer-cart';
import { getCart } from '../lib/db/repositories/cart';
import { getContactVerificationStatus } from '../lib/auth/contact-verification';
import { safeSignInReturnPath } from '../lib/auth/sign-in-destination';
import { readCheckoutPaymentCapabilities } from '../lib/checkout/payment-capabilities';
import { saveCustomerAddress, listCustomerAddresses } from '../lib/db/repositories/customers';
import { readControl, showControl } from '../lib/control-centre/access';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import { openCheckoutPayment } from './helpers/checkout-step-navigation';
import { ncmRateFixture } from './helpers/ncm-rate-fixture';

void test('cart selection works across sign-in, a missing query, a dropped reply and a later pause on mobile and desktop', t => checkoutBrowser(t, false));
void test('separate delivery orders resume per address after a dropped response and a pause on mobile and desktop', t => checkoutBrowser(t, true));

for (const width of [320, 1280]) void test('cart caps, weight prices and funded delivery through checkout at ' + width,
  t => checkoutBrowser(t, false, width));
async function checkoutBrowser(t: TestContext, splitRun: boolean, pricingWidth?: number) {
  const f = await ncmRateFixture(t);
  const actor = globalThis.publicCheckoutActor!;
  let staff = 'reviewer';
  if (pricingWidth) {
    f.sqlite.exec(`INSERT INTO users(id,email,display_name,status,created_at,updated_at)
      VALUES('rates-check','checker@local.hastabazaar.test','Fictional checker','active',1,1);
      INSERT INTO user_roles(user_id,role,assigned_at) VALUES('rates-check','super_admin',1)`);
    f.sqlite.prepare('UPDATE products SET packed_weight_grams=CASE WHEN id=? THEN 1500 ELSE 1000 END').run(f.productId);
  }
  const origin = 'https://public-checkout.test';
  const cart = await import('../app/api/cart/route');
  const checkout = await import('../app/api/checkout/route');
  const delivery = await import('../app/api/checkout/ncm-quote/route');
  const contacts = await import('../app/api/account/contact-verification/route');
  const forms = await import('../app/api/forms/[formId]/route');
  const medium = f.cart.items[0];
  await addOfferCartLine(f.db, f.cartHash, {
    productId: medium.productId, offerId: 'large', versionId: medium.offerVersionId!,
    publicVersionId: medium.publicVersionId!, pricePaisa: 100000, quantity: 1, requestId: crypto.randomUUID(),
  }, Date.now());
  const saved = await getCart(f.db, f.cartHash);
  await saveCustomerAddress(f.db, { userId: actor.userId, input: { ...f.body.address, label: 'Home', isDefault: true },
    requestId: crypto.randomUUID(), now: Date.now() });
  if (splitRun) await saveCustomerAddress(f.db, { userId: actor.userId,
    input: { ...f.body.address, locality: 'Family lane', recipientName: 'Other person', phone: '9811111133', label: 'Family', isDefault: false },
    requestId: crypto.randomUUID(), now: Date.now() });
  const checkoutUrl = checkoutPath('/checkout', undefined, medium.id);
  const switchSelection = async (mode: 'on' | 'paused') => {
    const key = splitRun ? 'splitCheckout' : 'cartSelection';
    const { setting } = await readControl(f.db, key);
    await saveControl(f.db, 'reviewer', {
      key, revision: setting.revision, currentStart: null,
      reason: 'Test the customer cart', starts: null, rule: { mode, shops: [], checks: [] },
    });
  };
  const boot = async (url: URL) => {
    const customer = globalThis.publicCheckoutActor;
    if (url.pathname === '/admin/control-centre') return { actor: staff, initial: await controlPanel(f.db) };
    if (url.pathname.startsWith('/orders/')) return { userId: customer?.userId, receiptRef: await hashOpaqueToken(decodeURIComponent(url.pathname.split('/').pop()!)) };
    const addresses = customer ? await listCustomerAddresses(f.db, customer.userId) : [];
    const ordersOpen = await showControl(f.db, 'orders');
    if (url.pathname === '/cart') return { ordersOpen, selectionEnabled: await showControl(f.db, 'cartSelection'), customerId: customer?.userId,
      splitEnabled: await showControl(f.db, 'splitCheckout'), splitChoices: customer ? await splitAddressChoices(customer.userId, addresses) : [] };
    const scope = await checkoutRequestScope(f.token, new Request(url));
    assert.ok(scope);
    const address = scope.split && scope.selection && customer
      ? await resolveSplitAddress(customer.userId, addresses, scope.selection, scope.split) : undefined;
    if (scope.split) assert.ok(address);
    return {
      ordersOpen, selection: scope.selection, split: scope.split, cartScope: scope.cartHash, policyContext: f.policyContext,
      ncmQuotesEnabled: true, serviceFee: f.serviceFee, deliveryRates: f.rates,
      paymentCapabilities: await readCheckoutPaymentCapabilities(f.db, { ...scope, customerId: customer?.userId }),
      ...(customer ? { customerId: customer.userId, customerEmail: customer.email, customerPhone: f.body.customerPhone,
        contactStatus: await getContactVerificationStatus(f.db, customer),
        savedAddresses: address ? [address] : addresses } : {}),
    };
  };
  const code = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { CheckoutForm } from './components/commerce/checkout-form';
      import { ControlCentre } from './components/admin/control-centre';
      import { CartView } from './components/commerce/cart-view';
      import { SplitReceipt } from './components/commerce/split-checkout';
      createRoot(document.querySelector('main')).render(location.pathname === '/admin/control-centre'
        ? <ControlCentre {...window.props} /> : location.pathname.startsWith('/orders/')
        ? <SplitReceipt {...window.props} /> : location.pathname === '/cart'
        ? <CartView {...window.props} /> : <CheckoutForm {...window.props} />);
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'checkout-framework', setup(b) {
      stubFixtureLink(b);
      stubFixtureImage(b);
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export function useRouter(){return{refresh(){}}}' }));
    }}],
  });
  const globals = await readFile('app/globals.css', 'utf8');
  const css = await postcss([tailwind()]).process(globals.replace("@import 'tailwindcss';",
    "@import 'tailwindcss' source(none);\n@source '../components/commerce';\n@source '../components/admin';\n@source '../components/account';\n@source '../components/ui';"),
    { from: 'app/globals.css' });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 844 } });
  page.setDefaultTimeout(8500);
  const errors: string[] = [];
  const orders: string[] = [];
  let dropReference = !splitRun && !pricingWidth;
  if (dropReference) globalThis.publicCheckoutActor = null;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: code.outputFiles[0].text });
    if (url.pathname === '/login') {
      const destination = safeSignInReturnPath(url.searchParams.get('return_to') ?? '');
      assert.equal(destination, checkoutUrl);
      globalThis.publicCheckoutActor = actor;
      return route.fulfill({ contentType: 'text/html',
        body: `<!doctype html><script>location.replace(${JSON.stringify(destination)})</script>` });
    }
    if (url.pathname === '/api/admin/control-centre') {
      assert.equal(req.headers()['x-hastabazaar-actor'], staff);
      const { password, expectsReview, ...input } = req.postDataJSON();
      if (input.key === 'deliverySubsidy' || input.key === 'ncmWeights') assert.equal(password, 'fixture proof');
      await saveControl(f.db, staff, input, Date.now(), [], expectsReview);
      return route.fulfill({ json: await controlPanel(f.db) });
    }
    if (url.pathname === '/admin/control-centre' || url.pathname === '/checkout' || url.pathname === '/cart' || (splitRun && url.pathname.startsWith('/orders/'))) {
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><style>${css.css}</style>
        <main style="padding:16px"></main><script>window.props=${JSON.stringify(await boot(url)).replaceAll('<', '\\u003c')}</script><script src="/app.js"></script>` });
    }
    if (url.pathname.startsWith('/orders/')) return route.fulfill({ contentType: 'text/html', body: 'Order complete' });
    const request = new Request(url, { method: req.method(), body: req.postData(), headers: { ...req.headers(),
      origin, cookie: 'hastabazaar_cart=' + f.token, 'content-type': 'application/json' } });
    let response: Response;
    if (url.pathname === '/api/account/contact-verification') response = await contacts.GET(request);
    else if (url.pathname.startsWith('/api/forms/')) {
      response = await forms.GET(request, { params: Promise.resolve({ formId: decodeURIComponent(url.pathname.slice('/api/forms/'.length)) }) });
    } else if (url.pathname === '/api/cart') {
      if (dropReference && url.searchParams.has('items')) {
        response = await cart.GET(new Request(origin + url.pathname, { headers: request.headers }));
        dropReference = false;
      } else response = await cart.GET(request);
    }
    else if (url.pathname === '/api/checkout/ncm-quote') response = await delivery.POST(request);
    else if (url.pathname === '/api/checkout') {
      orders.push(req.postData()!);
      response = await checkout.POST(request);
      if (!pricingWidth && orders.length === 1 && response.status === 201) return route.abort();
    } else return route.abort();
    return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const selectAll = page.getByRole('checkbox', { name: 'Select all items' });
  const shop = page.locator('section').filter({ hasText: 'Medium' }).getByRole('checkbox', { name: /^Select all from/ });
  const large = page.getByRole('checkbox', { name: /Select .*Large/ });
  if (pricingWidth) {
    await page.setViewportSize({ width: pricingWidth, height: 900 });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const change = async (name: string, fields: [string, string][]) => {
      staff = 'reviewer';
      await page.goto(origin + '/admin/control-centre');
      await page.getByLabel('Search settings').fill(name);
      await button('Manage ' + name).click();
      await page.getByLabel('Availability').selectOption('on');
      for (const [label, value] of fields) await page.getByLabel(label).fill(value);
      await page.getByLabel('Reason for change').fill('Test checkout with fictional rates');
      await fits();
      await button('Preview change').click();
      await fits();
      if (name === 'Cart limits') {
        await button('Confirm change').click();
        await page.getByText('Cart limits saved.', { exact: false }).waitFor();
        return;
      }
      await page.getByLabel('Your password').fill('fixture proof');
      await button('Send for approval').click();
      await button('Check pending changes · 1').waitFor();
      staff = 'rates-check';
      await page.reload();
      await button('Approvals').click();
      await page.getByRole('combobox', { name: 'Decision', exact: true }).selectOption('approve');
      await page.getByLabel('Reason for this decision').fill('Checked fictional funds and route');
      await page.getByLabel('Your password').fill('fixture proof');
      await fits();
      await button('Approve change').click();
      await page.getByText(name + ' approved and saved.').waitFor();
    };
    await change('Cart limits', [['Different items or choices', '1'], ['How many of each', '1']]);
    await change('NCM weight charges', [['Most each parcel can weigh', '2000'], ['Extra for each kg', '40']]);
    await change('Delivery discounts', [['Minimum item total', '500'], ['All money set aside', '300']]);
    await page.goto(origin + '/cart');
    await selectAll.check();
    assert.equal(await button('Go to checkout').isDisabled(), true);
    await page.getByRole('alert').filter({ hasText: 'Choose up to 1 different item' }).waitFor();
    await selectAll.uncheck();
    await shop.check();
    await large.uncheck();
    await fits();
    await page.locator('a:has-text("Go to checkout")').click();
    await openCheckoutPayment(page);
    await page.locator('aside').getByText('Delivery NPR 104', { exact: true }).waitFor();
    await page.locator('aside').getByText('Hastabazaar pays', { exact: true }).waitFor();
    await page.getByRole('checkbox').last().check();
    await fits();
    await button('Place order').click();
    await page.waitForURL('**/orders/**');
    assert.equal(orders.length, 1);
    assert.equal(JSON.parse(orders[0]).reviewedQuote.deliverySaving.amountPaisa, 10000);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM orders WHERE delivery_charge_paisa=10400 AND grand_total_paisa=90400').get()!.n, 1);
    assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
    assert.deepEqual(errors, []);
    return;
  }
  if (splitRun) {
    const choose = page.getByRole('button', { name: 'Send to different addresses' });
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(origin + '/admin/control-centre');
      await page.getByLabel('Search settings').fill('Send to different addresses');
      await page.getByRole('button', { name: 'Manage Send to different addresses' }).click();
      await page.getByLabel('Availability').selectOption('paused');
      await page.getByLabel('Reason for change').fill('Pause separate address orders');
      await page.getByRole('button', { name: 'Preview change' }).click();
      await fits();
      await page.getByRole('button', { name: 'Confirm change' }).click();
      await page.getByText('Send to different addresses saved.', { exact: false }).waitFor();
      await page.goto(origin + '/cart');
      await page.getByRole('heading', { name: 'Order summary' }).waitFor();
      assert.equal(await choose.count(), 0);
      await switchSelection('on');
      await page.reload();
      await selectAll.check();
      await large.uncheck();
      await choose.click();
      assert.equal(await page.getByRole('button', { name: 'Review order 1 of 1' }).isDisabled(), true);
      const destinations = page.getByRole('combobox');
      assert.equal(await destinations.count(), 2);
      await destinations.nth(1).selectOption({ index: 1 });
      await page.getByRole('button', { name: 'Review order 1 of 2' }).waitFor();
      await fits();
    }
    await page.getByRole('button', { name: 'Review order 1 of 2' }).click();
    await page.getByText('Order 1 of 2', { exact: true }).waitFor();
    assert.doesNotMatch(page.url(), /Home|Family|Fictional|9811111/);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /Home|Family|Fictional|9811111/);
    await openCheckoutPayment(page);
    assert.equal(await page.locator('aside li').count(), 1);
    await fits();
    await page.getByRole('checkbox').last().check();
    const lost = page.waitForEvent('requestfailed', req => new URL(req.url()).pathname === '/api/checkout');
    await page.getByRole('button', { name: 'Place order' }).click();
    await lost;
    await switchSelection('paused');
    await page.reload();
    await openCheckoutPayment(page);
    await page.getByRole('checkbox').last().check();
    await page.getByRole('button', { name: 'Try the same order again' }).click();
    await page.getByRole('heading', { name: 'Order 1 of 2 placed' }).waitFor();
    assert.equal(orders.length, 2);
    assert.equal(orders[0], orders[1]);
    assert.equal((await getCart(f.db, f.cartHash)).items.length, 2);
    await page.getByRole('link', { name: 'Continue with the next address' }).click();
    await page.getByText('Separate orders are paused. Try again later.').waitFor();
    assert.equal(await page.getByRole('link', { name: /Review order/ }).count(), 0);
    await switchSelection('on');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    const remaining = page.locator('article').filter({ hasNotText: 'Large' }).getByRole('checkbox');
    await remaining.uncheck();
    await page.getByText(/You unchecked an item for the next address/).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Review order 2 of 2' }).count(), 0);
    await remaining.check();
    await page.getByRole('link', { name: 'Review order 2 of 2' }).click();
    await page.getByText('Order 2 of 2', { exact: true }).waitFor();
    assert.equal(await page.getByRole('radio', { name: 'For someone else' }).isChecked(), true);
    await openCheckoutPayment(page);
    await fits();
    await page.getByRole('checkbox').last().check();
    await page.getByRole('button', { name: 'Place order' }).click();
    await page.getByRole('heading', { name: 'Order 2 of 2 placed' }).waitFor();
    assert.equal(orders.length, 3);
    assert.equal(JSON.parse(orders[0]).address.locality, f.body.address.locality);
    assert.equal(JSON.parse(orders[2]).address.locality, 'Family lane');
    assert.deepEqual([JSON.parse(orders[0]), JSON.parse(orders[2])].map(x => x.reviewedQuote.payablePaisa).sort((a, b) => a - b), [41000, 97000]);
    assert.deepEqual((await getCart(f.db, f.cartHash)).items.map(i => i.offerId), ['large']);
    assert.deepEqual(errors, []);
    return;
  }
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await switchSelection('paused');
    await page.goto(origin + '/cart');
    await page.getByRole('heading', { name: 'Order summary' }).waitFor();
    assert.equal(await page.getByRole('checkbox').count(), 0);
    await page.locator('a[href="/checkout"]').waitFor();
    await switchSelection('on');
    await page.reload();
    await selectAll.check();
    await selectAll.uncheck();
    assert.equal(await page.getByRole('button', { name: 'Go to checkout' }).isDisabled(), true);
    await page.getByText('Choose an item or shop to check out.').waitFor();
    await shop.check();
    await page.getByText('Selected items (2)').waitFor();
    await large.uncheck();
    assert.equal(await shop.evaluate(el => (el as HTMLInputElement).indeterminate), true);
    await page.getByText('Selected items (1)').waitFor();
    assert.equal(await page.locator('a:has-text("Go to checkout")').getAttribute('href'), checkoutUrl);
    await fits();
    await page.reload();
    await page.getByText('Selected items (1)').waitFor();
  }
  await page.locator('a:has-text("Go to checkout")').click();
  await page.getByRole('alert').filter({ hasText: 'match this checkout' }).waitFor();
  assert.equal(await page.locator('aside').count(), 0);
  await page.getByRole('button', { name: 'Try loading again' }).click();
  await page.getByRole('region', { name: 'Selected items' }).waitFor();
  await fits();
  await page.getByRole('link', { name: 'Sign in to continue' }).click();
  await page.waitForURL(origin + checkoutUrl);
  await openCheckoutPayment(page);
  await page.locator('aside').getByText('Delivery NPR 170', { exact: true }).waitFor();
  assert.equal(await page.locator('aside li').count(), 1);
  assert.deepEqual(f.requests, ['POKHARA']);
  await page.getByRole('checkbox').last().check();
  const lost = page.waitForEvent('requestfailed', req => req.url() === origin + checkoutPath('/api/checkout', undefined, medium.id));
  await page.getByRole('button', { name: 'Place order' }).click();
  await lost;
  await switchSelection('paused');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await openCheckoutPayment(page);
  await fits();
  await page.getByRole('checkbox').last().check();
  await page.getByRole('button', { name: 'Try the same order again' }).click();
  await page.waitForURL('**/orders/**');
  assert.equal(orders.length, 2);
  assert.equal(orders[0], orders[1]);
  assert.deepEqual((await getCart(f.db, f.cartHash)).items, saved.items.filter(i => i.id !== medium.id));
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM orders WHERE delivery_charge_paisa=17000 AND grand_total_paisa=97000').get()!.n, 1);
  // Stop checkout independently of item selection. The remaining items stay
  // available and both a direct checkout link and the cart explain the pause.
  await switchSelection('on');
  await page.goto(origin + '/admin/control-centre');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Emergency').click();
  await button('Review pause for New orders').click();
  await page.getByLabel('Reason for change').fill('Pause orders during a delivery delay.');
  await button('Preview change').click();
  await button('Confirm change').click();
  await page.getByText('New orders saved.', { exact: false }).waitFor();
  const calls = [...f.requests];
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(origin + '/cart');
    await page.getByText('New orders are paused. Your cart is saved. Try again later.').waitFor();
    await selectAll.check();
    assert.equal(await button('Go to checkout').isDisabled(), true);
    await fits();
    await page.goto(origin + '/checkout');
    await page.getByRole('heading', { name: 'New orders are paused' }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'My orders' }).getAttribute('href'), '/account/orders');
    assert.equal(await button('Place order').count(), 0);
    await fits();
  }
  assert.deepEqual(f.requests, calls);
  assert.equal(orders.length, 2);
  assert.deepEqual((await getCart(f.db, f.cartHash)).items, saved.items.filter(i => i.id !== medium.id));
  assert.deepEqual(errors, []);
}
