import './helpers/public-checkout-runtime';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import { getContactVerificationStatus } from '../lib/auth/contact-verification';
import { readCheckoutPaymentCapabilities } from '../lib/checkout/payment-capabilities';
import { listCustomerAddresses, saveCustomerAddress } from '../lib/db/repositories/customers';
import { getDeliveryRates } from '../lib/db/repositories/delivery-rates';
import { publishFormDraft, saveFormDraft } from '../lib/db/repositories/form-catalog';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';
import { openCheckoutPayment } from './helpers/checkout-step-navigation';
import { ncmDemoCheckoutFixture } from './helpers/ncm-demo-checkout-fixture';

for (const width of [360, 1280]) void test('Super Admin edits the extra shop rate through to checkout at ' + width, async t => {
  // Keep the two-shop cart but use only manual rates. All browser requests are intercepted.
  const f = await ncmDemoCheckoutFixture(t);
  globalThis.publicCheckoutNcmDemoToken = undefined;
  globalThis.publicCheckoutNcmDemoPickupBranches = undefined;
  const buyer = globalThis.publicCheckoutActor!;
  const reviewer = f.sqlite.prepare("SELECT auth_subject, email FROM users WHERE id='reviewer'").get()!;
  for (const formId of ['staff.delivery-rate', 'commerce.promo-quote']) {
    const settings = { formId, actorId: 'reviewer', actorRole: 'super_admin' as const, expectedPublishedVersion: 0,
      reason: 'Use a fictional form for this isolated checkout.', now: Date.now() };
    const draft = await saveFormDraft(f.db, { ...settings, config: { formId, fields: [] }, requestId: 'draft-' + formId });
    await publishFormDraft(f.db, { ...settings, draftId: draft.id, expectedDraftRevision: draft.revision, requestId: 'publish-' + formId });
  }
  await saveCustomerAddress(f.db, { userId: buyer.userId, input: { ...f.body.address, label: 'Home', isDefault: true },
    requestId: crypto.randomUUID(), now: Date.now() });
  const rates = await import('../app/api/admin/delivery-rates/route');
  const cart = await import('../app/api/cart/route');
  const checkout = await import('../app/api/checkout/route');
  const contacts = await import('../app/api/account/contact-verification/route');
  const forms = await import('../app/api/forms/[formId]/route');
  const bundle = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { CheckoutForm } from './components/commerce/checkout-form';
      import { DeliveryRateSettings } from './components/admin/delivery-rate-settings';
      createRoot(document.querySelector('main')).render(location.pathname === '/admin/delivery-rates'
        ? <DeliveryRateSettings {...window.props} /> : <CheckoutForm {...window.props} />);
    ` },
    bundle: true, write: false, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'fixture-navigation', setup(b) {
      stubFixtureLink(b);
      stubFixtureImage(b);
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export function useRouter(){return{refresh(){}}}' }));
    }}],
  });
  const globals = await readFile('app/globals.css', 'utf8');
  const css = await postcss([tailwind()]).process(globals.replace("@import 'tailwindcss';",
    "@import 'tailwindcss' source(none);\n@source '../components/commerce';\n@source '../components/admin/delivery-rate-settings.tsx';\n@source '../components/forms';\n@source '../components/ui';"),
    { from: 'app/globals.css' });
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const origin = 'https://public-checkout.test';
  let writes = 0;
  await page.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text });
    if (url.pathname === '/admin/delivery-rates' || url.pathname === '/checkout') {
      const props = url.pathname === '/admin/delivery-rates' ? { rates: await getDeliveryRates(f.db) } : {
        cartScope: f.cartHash, policyContext: f.policyContext, serviceFee: f.serviceFee, deliveryRates: await getDeliveryRates(f.db),
        paymentCapabilities: await readCheckoutPaymentCapabilities(f.db, { cartHash: f.cartHash, customerId: buyer.userId }),
        customerId: buyer.userId, customerEmail: buyer.email, customerPhone: f.body.customerPhone,
        contactStatus: await getContactVerificationStatus(f.db, buyer), savedAddresses: await listCustomerAddresses(f.db, buyer.userId),
      };
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><style>${css.css}</style>
        <main style="padding:16px"></main><script>window.props=${JSON.stringify(props).replaceAll('<', '\\u003c')}</script><script src="/app.js"></script>` });
    }
    if (url.pathname.startsWith('/orders/')) return route.fulfill({ contentType: 'text/html', body: 'Order placed' });
    const request = new Request(url, { method: req.method(), body: req.postData(), headers: { ...req.headers(),
      origin, cookie: 'hastabazaar_cart=' + f.token, 'content-type': 'application/json' } });
    let response: Response;
    if (url.pathname === '/api/admin/delivery-rates') {
      writes++;
      response = await rates.PUT(request);
    } else if (url.pathname.startsWith('/api/forms/')) {
      response = await forms.GET(request, { params: Promise.resolve({ formId: decodeURIComponent(url.pathname.slice('/api/forms/'.length)) }) });
    } else if (url.pathname === '/api/account/contact-verification') response = await contacts.GET(request);
    else if (url.pathname === '/api/cart') response = await cart.GET(request);
    else if (url.pathname === '/api/checkout') response = await checkout.POST(request);
    else return route.abort();
    if (!response.ok) errors.push(url.pathname + ' ' + await response.clone().text());
    return route.fulfill({ status: response.status, contentType: 'application/json', body: await response.text() });
  });
  const fits = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  globalThis.publicCheckoutActor = { userId: 'reviewer', authSubject: String(reviewer.auth_subject), email: String(reviewer.email) };
  await page.goto(origin + '/admin/delivery-rates');
  const field = page.getByLabel('Each extra shop');
  const percent = width === 360 ? 0 : 20;
  const amount = width === 360 ? 150 : 180;
  assert.equal(await field.inputValue(), '50');
  await field.fill(String(percent));
  await page.getByLabel('Reason for change').fill('Check the delivery charge for two shops.');
  const save = page.getByRole('button', { name: 'Save rates for future orders' });
  await save.click();
  const dialog = page.getByRole('dialog');
  assert.match(await dialog.innerText(), new RegExp('from 50% to ' + percent + '%'));
  await fits();
  await dialog.getByRole('button', { name: 'Go back' }).click();
  assert.equal(writes, 0);
  await save.click();
  await dialog.getByRole('button', { name: 'Save delivery charges' }).click();
  await page.getByText('Manual delivery rates saved for future orders.').waitFor();
  assert.equal(writes, 1);
  await page.reload();
  assert.equal(await field.inputValue(), String(percent));
  await fits();
  globalThis.publicCheckoutActor = buyer;
  await page.goto(origin + '/checkout');
  await openCheckoutPayment(page);
  await page.locator('aside').getByText('NPR ' + amount, { exact: true }).waitFor();
  if (!percent) await page.locator('aside').getByText(/One delivery fee covers all the parcels/).waitFor();
  await fits();
  await page.getByRole('radio', { name: 'Cash on delivery', exact: true }).check();
  await page.getByRole('checkbox').last().check();
  await page.getByRole('button', { name: 'Place order', exact: true }).click();
  await page.waitForURL('**/orders/*');
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) n FROM orders WHERE delivery_charge_paisa=?').get(amount * 100)?.n, 1);
  assert.deepEqual(errors, []);
});
