import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import tailwind from '@tailwindcss/postcss';
import { build } from 'esbuild';
import { chromium, type Locator } from 'playwright';
import postcss from 'postcss';
import { stubFixtureImage, stubFixtureLink } from './helpers/browser-fixture-link';

// Keep the real seller link decision, account layout, header, drawer and phone tabs.
// Only the signed-in identity and the data those components read are fictional.
const fixtures: Record<string, string> = {
  'cloudflare:workers': `export const env = { DB: {
    prepare(sql){return {bind(subject){return {async first(){
      const role=document.body.dataset.role;
      if ((document.body.dataset.dropdownPaused==='true' && subject==='control:accountDropdown') ||
          (document.body.dataset.paused==='true' && ['control:staffShortcuts','control:twoStepSetup'].includes(subject)))
        return {value:JSON.stringify({revision:'pause',rule:{mode:'paused',shops:[],checks:[]},planned:null})};
      if(sql.includes('marketplace_settings'))return role==='admin'&&subject==='control:accountProtection'
        ?{value:JSON.stringify({revision:'policy',rule:{mode:'off',shops:[],checks:[]},planned:null})}:null;
      if(sql.includes('FROM user_roles')&&subject==='sample-user')
        return ['approved','admin','super_admin'].includes(role)?{role}:null;
      if (subject !== 'sample-subject') return null;
      const staffRole = role.replace(/_only$/, '');
      return ['admin','super_admin'].includes(staffRole)
        ? {subject, role:staffRole, isCustomer: Number(!role.endsWith('_only'))} : null;
    }}}}}
  } }`,
  'next/navigation': `import {useSyncExternalStore} from 'react';
    const subscribe = fn => { addEventListener('popstate',fn); return () => removeEventListener('popstate',fn) };
    export const usePathname = () => useSyncExternalStore(subscribe, () => location.pathname);
    export const useRouter = () => ({})`,
  '@/app/auth': `
    export const getAuthenticatedUser = async () => document.body.dataset.role === 'guest' ? null : {userId:'sample-subject'};
    export const signInPath = path => '/login?return_to=' + encodeURIComponent(path);
    export const signOutPath = () => '/logout';`,
  '@/lib/auth/customer': `export const requireCustomerPage = async () => ({
    authSubject:'sample-subject', userId:'sample-user', displayName:'Sam', email:'sam@example.invalid', isSuperAdmin:Number(document.body.dataset.role==='super_admin'),isAdmin:Number(document.body.dataset.role==='admin')
  })`,
  '@/lib/db/d1': 'export const requireDatabase = env => env.DB',
  '@/lib/db/repositories/seller-center-access': `
    export async function getSellerCenterAccess(db, subject) {
      if (subject !== 'sample-subject') throw new Error('Expected the signed-in subject');
      const role = document.body.dataset.role;
      if (['customer','admin','super_admin','admin_only','super_admin_only'].includes(role)) return null;
      return {authSubject:subject, userId:'sample-user', sellerId:'sample-shop', tradingName:'Sample Pottery', approvedSeller:role === 'approved',
        approvedManagedMaker:role === 'managed', status:role === 'managed' ? 'under_review' : role};
    }`,
  '@/lib/riders/repository': 'export const riderProfile = async () => null',
  '@/lib/catalog/shop-query': `
    export const loadQueryPresentationConfig = async () => ({config:null,unavailable:false});
    export const queryFieldPresentation = (key,config,field,defaults) => defaults;`,
  '@/components/layout/site-footer': 'export const SiteFooter = () => null',
  './account-overview-data': `export const readAccountOverview = async () => ({
    addresses:[], wishlist:[], questions:[], banks:[], cases:[], onTheWay:[],
    rewards:{state:{status:'inactive'},balancePoints:0,walletBalancePaisa:0}
  })`,
};

async function renderBundle() {
  const result = await build({
    stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
      import { Children, cloneElement } from 'react';
      import { createRoot } from 'react-dom/client';
      import AccountLayout from './app/account/layout';
      import AccountPage from './app/account/page';
      import AccountSecurity from './app/account/security/page';
      import { SiteHeader } from './components/layout/site-header';
      async function screen() {
        if (location.pathname === '/shop') return SiteHeader({});
        const layout = await AccountLayout({children: location.pathname === '/account/security' ? await AccountSecurity() : await AccountPage()});
        const children = await Promise.all(Children.toArray(layout.props.children).map(child =>
          child.type === SiteHeader ? SiteHeader(child.props) : child));
        return cloneElement(layout, {}, children);
      }
      screen().then(view => createRoot(document.getElementById('root')).render(view));` },
    bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.module.css': 'local-css' }, outfile: 'account.js',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'account-return-fixtures', setup(builder) {
      stubFixtureLink(builder);
      stubFixtureImage(builder);
      builder.onResolve({ filter: /^(cloudflare:|next\/|@\/|\.\/account-overview-data$)/ }, ({ path }) =>
        Object.hasOwn(fixtures, path) ? { path, namespace: 'fixture' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents: fixtures[path], resolveDir: process.cwd() }));
    } }],
  });
  const styles = (await readFile('app/globals.css', 'utf8')).replace("@import 'tailwindcss';",
    "@import 'tailwindcss' source(none);\n@source '../components';\n@source './account';");
  const globals = await postcss([tailwind()]).process(styles, { from: 'app/globals.css' });
  return {
    script: result.outputFiles.find(file => file.path.endsWith('.js'))!.text,
    css: globals.css + result.outputFiles.find(file => file.path.endsWith('.css'))!.text,
  };
}

async function expectReachable(link: Locator, destination: string) {
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), destination);
  assert.ok(await link.evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth &&
      node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }), destination + ' must be visible and clickable without scrolling');
}

void test('Account shortcuts follow access and close after navigation while sellers can still return to work', { timeout: 90000 }, async () => {
  const { script, css } = await renderBundle();
  const mark = await readFile('public/brand/hastabazaar-mark-96.png');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const origin = 'https://account.test';
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    let role = 'approved';
    let paused = false;
    let dropdownPaused = false;
    let signOuts = 0;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin && url.pathname === '/logout' && request.method() === 'POST') {
        signOuts++;
        return route.fulfill({ contentType: 'text/html', body: '<main>Signed out</main>' });
      }
      if (url.origin !== origin || request.method() !== 'GET') {
        errors.push('Unexpected request ' + request.method() + ' ' + url.pathname);
        return route.abort();
      }
      switch (url.pathname) {
        case '/account':
        case '/account/orders':
        case '/account/security':
        case '/shop':
          return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
            <meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css">
            <body data-role="${role}" data-paused="${paused}" data-dropdown-paused="${dropdownPaused}"><div id="root"></div><script src="/account.js"></script></body>` });
        case '/account.js': return route.fulfill({ contentType: 'text/javascript', body: script });
        case '/style.css': return route.fulfill({ contentType: 'text/css', body: css });
        case '/brand/hastabazaar-mark-96.png': return route.fulfill({ contentType: 'image/png', body: mark });
        case '/api/cart': return route.fulfill({ json: { itemCount: 0 } });
        case '/api/account/rewards': return route.fulfill({ json: {} });
        case '/seller':
        case '/seller/registration': return route.fulfill({ contentType: 'text/html', body: '<main>Seller destination</main>' });
        default: return route.abort();
      }
    });

    const header = page.locator('#storefront-header');
    const account = page.locator('.account-sidebar');
    const dashboard = { name: /^Seller dashboard/ };
    const trigger = header.getByRole('button', { name: 'Account', exact: true });
    const menu = page.getByRole('menu');
    const option = (name: string) => menu.getByRole('menuitem', { name, exact: true });
    const openMenu = async () => {
      await trigger.click();
      await menu.waitFor();
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    };
    const dismiss = async () => {
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.ok(await trigger.evaluate(el => el === document.activeElement));
    };
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      role = 'approved';
      await page.goto(origin + '/shop');
      await expectReachable(header.getByRole('link', dashboard), '/seller');
      await openMenu();
      assert.equal(await trigger.evaluate(el => getComputedStyle(el).color), 'rgb(255, 255, 255)');
      if (process.env.HB_ACCOUNT_SCREENSHOTS)
        await page.screenshot({ path: process.env.HB_ACCOUNT_SCREENSHOTS + '/account-' + width + '.png', animations: 'disabled' });
      for (const [label, path] of [
        ['My dashboard', '/account'], ['My orders', '/account/orders'], ['Returns & refunds', '/account/refunds'],
        ['Wallet & rewards', '/account/wallet'], ['My profile', '/account/profile'], ['Addresses', '/account/addresses'],
        ['Seller dashboard', '/seller'],
      ]) await expectReachable(option(label), path);
      assert.equal(await menu.locator('a[href="/admin"]').count(), 0);
      assert.equal(await option('Sign out').count(), 1);
      await dismiss();
      await trigger.press('ArrowDown');
      await menu.locator('a[href="/account"]:focus').waitFor();
      await page.keyboard.press('ArrowDown');
      await menu.locator('a[href="/account/orders"]:focus').waitFor();
      await page.keyboard.press('Enter');
      await page.waitForURL(origin + '/account/orders');
      await menu.waitFor({state:'hidden'});
      await openMenu();
      assert.equal(await option('My orders').getAttribute('aria-current'), 'page');
      await page.evaluate(() => document.addEventListener('click', e => e.preventDefault(), { once: true }));
      await option('My orders').click();
      await menu.waitFor({state:'hidden'});
      await openMenu();
      if (width < 768) {
        await page.mouse.click(1, 1);
        await menu.waitFor({state:'hidden'});
        await page.getByRole('link', { name: 'You', exact: true }).click();
      } else await option('My dashboard').click();
      await page.waitForURL(origin + '/account');
      await expectReachable(header.getByRole('link', dashboard), '/seller');
      const shortcut = account.getByRole('link', dashboard);
      await expectReachable(shortcut, '/seller');
      assert.equal(await page.getByRole('link', { name: /Sell with us/ }).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const cards = page.locator('section[aria-labelledby="account-shortcuts"] a');
      await cards.first().waitFor();
      const bounds = await cards.evaluateAll(nodes => {
        const first = nodes[0].querySelector('span')!;
        const before = first.textContent;
        first.textContent = 'फिर्ता र साटफेर गर्न अनुरोध गर्नुहोस् · Returns and exchanges';
        const rows = nodes.map(node => {
          const [label, hint] = node.querySelectorAll('span');
          return { row: node.getBoundingClientRect().top, label: label.getBoundingClientRect().top,
            end: label.getBoundingClientRect().bottom, hint: hint.getBoundingClientRect().top,
            fits: node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight };
        });
        first.textContent = before;
        return rows;
      });
      assert.ok(bounds.length >= 2 && bounds[0].row === bounds[1].row);
      assert.ok(bounds[0].end > bounds[1].end, 'the long bilingual label should wrap');
      for (const card of bounds) {
        const first = bounds.find(item => item.row === card.row)!;
        assert.equal(card.label, first.label);
        assert.equal(card.hint, first.hint);
        assert.ok(card.end <= card.hint && card.fits);
      }
      await shortcut.click();
      await page.waitForURL(origin + '/seller');
      await page.goto(origin + '/account');
      await page.getByRole('main').waitFor();
      await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
      await expectReachable(header.getByRole('link', dashboard), '/seller');
      if (width < 768) {
        const summary = page.getByLabel('My account menu');
        const panel = account.locator('details');
        await summary.click();
        const orders = account.getByRole('link', { name: 'My orders' });
        assert.equal(await orders.getAttribute('href'), '/account/orders');
        // Client navigation keeps the layout mounted. A page reload would conceal a stuck menu.
        await page.evaluate(() => document.addEventListener('click', e => e.preventDefault(), { once: true }));
        await orders.click();
        assert.equal(await panel.getAttribute('open'), null);
        await summary.click();
        await summary.press('Escape');
        assert.equal(await panel.getAttribute('open'), null);
        await summary.click();
        await page.evaluate(() => {
          history.pushState(null, '', '/account/orders');
          dispatchEvent(new PopStateEvent('popstate'));
        });
        await account.locator('details:not([open])').waitFor();
        await openMenu();
        await page.goBack();
        await menu.waitFor({ state: 'hidden' });
        await summary.click();
        await page.getByRole('button', { name: 'Open navigation menu' }).click();
        assert.equal(await panel.getAttribute('open'), null);
        const drawer = page.getByRole('dialog');
        await drawer.waitFor();
        await page.evaluate(() => {
          history.pushState(null, '', '/account/orders');
          dispatchEvent(new PopStateEvent('popstate'));
        });
        await drawer.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: 'Open navigation menu' }).click();
        const link = drawer.getByRole('link', dashboard);
        // Wait for the drawer to slide in without scrolling the link into view.
        await page.waitForFunction(() => {
          const box = document.querySelector('[role="dialog"]')?.getBoundingClientRect();
          return box && box.left >= 0 && box.right <= innerWidth;
        });
        assert.equal(await drawer.evaluate(node => node.scrollTop), 0);
        await expectReachable(link, '/seller');
        assert.equal(await drawer.getByRole('link').first().getAttribute('href'), '/seller');
        await link.click();
      } else {
        await header.getByRole('link', dashboard).press('Enter');
      }
      await page.waitForURL(origin + '/seller');

      for (const [accountRole, label, href] of [
        ['managed', /^Seller dashboard/, '/seller'],
        ['draft', /^Continue seller application/, '/seller/registration'],
        ['submitted', /^View seller application/, '/seller'],
      ] as const) {
        role = accountRole;
        await page.goto(origin + '/account');
        await expectReachable(header.getByRole('link', { name: label }), href);
        await expectReachable(account.getByRole('link', { name: label }), href);
        await openMenu();
        assert.equal(await menu.getByRole('menuitem', { name: label }).getAttribute('href'), href);
        await dismiss();
        if (accountRole !== 'managed') assert.equal(await page.getByRole('link', dashboard).count(), 0);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      for (role of ['admin','super_admin']) {
        const name=role==='admin'?'Admin dashboard':'Back to Super Admin';
        await page.goto(origin+'/shop');
        await expectReachable(page.getByRole('link',{name,exact:true}),'/admin');
        await openMenu();
        assert.equal(await option(name).getAttribute('href'), '/admin');
        assert.equal(await option('My orders').getAttribute('href'), '/account/orders');
        await dismiss();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if(width<768){
          await page.getByRole('button',{name:'Open navigation menu'}).click();
          const link=page.getByRole('dialog').getByRole('link',{name,exact:true});
          assert.equal(await link.getAttribute('href'),'/admin');
        }
        await page.goto(origin+'/account');
        await expectReachable(account.getByRole('link',{name,exact:true}),'/admin');
        const safety=page.getByRole('main').locator('a[href="/account/security"]');
        assert.equal(await safety.count(),role==='admin'?0:1);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      for (role of ['admin_only', 'super_admin_only']) {
        const name = role === 'admin_only' ? 'Admin dashboard' : 'Back to Super Admin';
        for (const hideStaffLink of [false, true]) {
          paused = hideStaffLink;
          await page.goto(origin + '/shop');
          await openMenu();
          await menu.getByText(/sign in with a customer account/i).waitFor();
          assert.equal(await option(name).count(), hideStaffLink ? 0 : 1);
          assert.equal(await option('Sign out').count(), 1);
          assert.equal(await page.locator('a[href^="/account"], a[href="/cart"], [data-storefront-phone-tabs]').count(), 0);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await dismiss();
          if (width < 768) {
            await page.getByRole('button', { name: 'Open navigation menu' }).click();
            const drawer = page.getByRole('dialog');
            await drawer.waitFor();
            assert.equal(await drawer.getByRole('link', { name, exact:true }).count(), hideStaffLink ? 0 : 1);
            assert.equal(await drawer.locator('a[href^="/account"]').count(), 0);
            assert.equal(await drawer.getByRole('link', {name:'Shop all'}).getAttribute('href'), '/shop');
          }
          dropdownPaused = true;
          await page.goto(origin + '/shop');
          await header.getByRole('button', {name:'Sign out'}).waitFor();
          assert.equal(await trigger.count(), 0);
          assert.equal(await page.locator('a[href^="/account"], a[href="/cart"]').count(), 0);
          assert.equal(await page.locator('a[href="/admin"]').count(), hideStaffLink ? 0 : 1);
          dropdownPaused = false;
        }
        paused = false;
      }
      for (role of ['customer', 'guest']) {
        await page.goto(origin + (role === 'guest' ? '/shop' : '/account'));
        await header.getByRole('link', { name: /Sell with us/ }).waitFor();
        if (role === 'customer') {
          await openMenu();
          assert.equal(await menu.locator('a[href^="/seller"], a[href="/admin"]').count(), 0);
          await dismiss();
        } else {
          assert.equal(await trigger.count(), 0);
          await header.getByRole('link', {name:'Sign in', exact:true}).waitFor();
        }
        assert.equal(await page.locator('a[href="/admin"]').count(),0);
        assert.equal(await page.getByRole('link', dashboard).count(), 0);
        if (width < 768) {
          await page.getByRole('button', { name: 'Open navigation menu' }).click();
          const drawer = page.getByRole('dialog');
          assert.equal(await drawer.getByRole('link', { name: /Become a seller/ }).getAttribute('href'), '/sell');
          assert.equal(await drawer.getByRole('link', dashboard).count(), 0);
        }
      }
      dropdownPaused = true;
      role = 'approved';
      await page.goto(origin + '/shop');
      await expectReachable(header.getByRole('link', { name: width < 768 ? 'My account' : 'Account', exact:true }), '/account');
      assert.equal(await trigger.count(), 0);
      dropdownPaused = false;
      paused = true;
      for (role of ['admin', 'super_admin']) {
        await page.goto(origin + '/shop');
        await header.waitFor();
        await openMenu();
        assert.equal(await menu.locator('a[href="/admin"]').count(), 0);
        await dismiss();
        if (width < 768) {
          await page.getByRole('button', { name: 'Open navigation menu' }).click();
          await page.getByRole('dialog').waitFor();
        }
        assert.equal(await page.locator('a[href="/admin"]').count(), 0);
        await page.goto(origin + '/account');
        const name = role === 'admin' ? 'Admin dashboard' : 'Back to Super Admin';
        await expectReachable(account.getByRole('link', { name, exact: true }), '/admin');
      }
      for (role of ['customer', 'approved', 'admin', 'super_admin']) {
        await page.goto(origin + '/account/security');
        await page.getByText(/New optional setups are on hold/).waitFor();
        const link = page.getByRole('main').getByRole('link', { name: role === 'customer' ? 'Manage two-step sign-in' : 'Open security' });
        assert.equal(await link.getAttribute('href'), role === 'customer' ? '/security?return_to=%2Faccount%2Fsecurity' : '/security');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      paused = false;
      role = 'customer';
      await page.goto(origin + '/account/security');
      await page.getByText(/Use a code from your phone/).waitFor();
      assert.equal(await page.getByText(/New optional setups are on hold/).count(), 0);
    }
    assert.equal(signOuts, 0);
    role = 'approved';
    await page.goto(origin + '/shop');
    for (const width of [320, 375, 640, 768, 1023, 1024, 1280]) {
      await page.setViewportSize({width, height: 800});
      await openMenu();
      await expectReachable(option('Addresses'), '/account/addresses');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await dismiss();
    }
    await page.setViewportSize({width:320,height:430});
    await openMenu();
    assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight));
    await option('Sign out').click();
    await page.waitForURL(origin + '/logout');
    assert.equal(signOuts, 1);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
