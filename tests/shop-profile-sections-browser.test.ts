import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { readyMaker } from './helpers/company-store-lifecycle-fixture';
import { getPublicProfileWorkspace } from '../lib/sellers/public-profile';
import { getProfileContactLocations } from '../lib/sellers/profile-contact-locations';
import { resolvePublishedForm } from '../lib/forms/runtime';
import { shopShortcuts } from '../lib/sellers/profile-sections';

void test('shop sections keep drafts when switching, expose urgent fixes, and open shared links on phones and desktops', async (t) => {
  const f = await readyMaker();
  try {
    const workspace = await getPublicProfileWorkspace(
      f.db,
      'maker',
      'maker-user',
      'owner',
      f.now,
    );
    const contacts = await getProfileContactLocations(
      f.db,
      'maker',
      'maker-user',
    );
    const config = await resolvePublishedForm(f.db, 'seller.maker-profile');
    const bundle = await build({
      stdin: {
        sourcefile: 'profile-sections.tsx',
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
   import React from 'react';import {createRoot} from 'react-dom/client';
   import {SellerAccountMenu} from './components/seller/seller-account-menu';
   import {ShopProfileSections} from './components/seller/shop-profile-sections';
   import {PublicProfileEditor,ProfileCorrections,ProfileReviewHistory} from './components/seller/public-profile-editor';
   import {ProfileContactLocations} from './components/seller/profile-contact-locations';
   const workspace=${JSON.stringify(workspace)},contacts=${JSON.stringify(contacts)};
   const fields={sellerId:"maker",workspace};
   const limited=location.search.includes('limited');
   // Simulate the router updating history without the browser's hashchange event.
   document.addEventListener('click', event => {
     const link = event.target.closest('dialog a');
     if (!event.defaultPrevented && link?.hash && link.pathname === location.pathname) {
       event.preventDefault();
       history.pushState(null, '', link.href);
     }
   });
   createRoot(document.getElementById("root")).render(
    <main style={{maxWidth:'64rem',margin:'auto'}} className="mx-auto max-w-5xl p-4 text-[#14213D]">
     <h1 className="font-heading text-3xl">Shop profile</h1>
     <SellerAccountMenu actorId="maker-user" sellerId="maker" name="Test shop" initials="TS"
       securityHref="/account/security" publicHref={null} signOut={<button>Sign out</button>} />
     <ShopProfileSections openRequests={0} panels={{
      'shop-details':<PublicProfileEditor {...fields}/>,
      contacts:<ProfileContactLocations sellerId="maker" ownerId="maker-user" workspace={contacts}/>,
      corrections:<ProfileCorrections {...fields}/>,
      history:<ProfileReviewHistory history={[]}/>,
      workshop:limited?null:<h2>Private workshop location</h2>,
      holiday:limited?null:<h2 id="holiday-heading">Holiday Mode</h2>,
     }}/>
    </main>);
  `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'iife',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'fixture-router',
          setup(b) {
            stubFixtureLink(b);
            b.onResolve({ filter: /^next\/navigation$/ }, () => ({
              path: 'router',
              namespace: 'fixture',
            }));
            b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
              contents: 'export function useRouter(){return {refresh(){}}}',
              loader: 'js',
            }));
          },
        },
      ],
    });
    const css = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components/seller';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH,
    });
    try {
      for (const width of [375, 1366])
        await t.test(String(width) + 'px', async () => {
          const page = await browser.newPage({
            viewport: { width, height: 900 },
          });
          page.setDefaultTimeout(6000);
          const errors: string[] = [],
            sent: Record<string, unknown>[] = [];
          page.on('pageerror', (err) => errors.push(err.message));
          await page.route('**/*', (route) => {
            const req = route.request(),
              url = new URL(req.url());
            if (url.origin !== 'https://shop.test') return route.abort();
            if (url.pathname === '/api/seller/account-menu')
              return route.fulfill({ json: { menu: { status: 'Not live yet', view: 'preview', edit: 'profile' } } });
            if (url.pathname.startsWith('/api/forms/'))
              return route.fulfill({ json: { config } });
            if (
              url.pathname === '/api/seller/public-profile' &&
              req.method() === 'POST'
            ) {
              sent.push(req.postDataJSON());
              return route.fulfill({ json: { ok: true, result: 'example' } });
            }
            if (url.pathname === '/seller/profile')
              return route.fulfill({
                contentType: 'text/html',
                body:
                  '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
                  css +
                  '</style></head><body><div id="root"></div></body></html>',
              });
            return route.abort();
          });
          const open = async (hash: string) => {
            await page.goto('https://shop.test/seller/profile' + hash);
            await page.addScriptTag({ content: bundle.outputFiles[0].text });
            await page
              .locator(
                '#shop-sections + section[hidden],#shop-sections ~ section[hidden]',
              )
              .first()
              .waitFor({ state: 'attached' });
          };
          const nav = page.getByRole('navigation', { name: 'Shop sections' }),
            link = (name: string) =>
              nav.getByRole('link', { name, exact: true });
          const fit = async () =>
            assert.equal(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth + 1,
              ),
              true,
            );
          await open('');
          for (const { name } of shopShortcuts)
            assert.equal(await link(name).isVisible(), true);
          const draft = page.getByRole('textbox', {
            name: 'About your craft',
            exact: true,
          });
          await draft.fill('Keep this private draft');
          await link('Contact details').click();
          const phone = page.getByLabel(/^Public support phone/);
          await phone.fill('9812345678');
          await page
            .getByLabel('Full private pickup address')
            .fill('Private sample pickup');
          await fit();
          await link('Urgent fixes').click();
          await fit();
          assert.equal(
            await page
              .getByRole('button', { name: 'Send request for review' })
              .isDisabled(),
            true,
          );
          await page
            .getByLabel('What went wrong?')
            .selectOption('location_correction');
          assert.equal(
            await page
              .getByRole('checkbox', { name: 'Public city' })
              .isChecked(),
            true,
          );
          await page
            .getByRole('textbox', { name: 'Public city' })
            .fill('Pokhara');
          await page
            .getByLabel(/Tell us what to fix/)
            .fill('The public city is incorrect.');
          await page.getByRole('heading', { name: 'Urgent fixes' }).click();
          await page.mouse.move(0, 0);
          if (process.env.HB_TODAY_SCREENSHOTS)
            await page.screenshot({
              path:
                process.env.HB_TODAY_SCREENSHOTS +
                '/sections-' +
                width +
                '.png',
              fullPage: true,
            });
          await page
            .getByRole('button', { name: 'Send request for review' })
            .click();
          await page
            .getByText(
              'Profile action recorded. Refreshing the current version.',
            )
            .waitFor();
          assert.equal(sent.length, 1);
          assert.deepEqual(sent[0].desired, { publicCity: 'Pokhara' });
          assert.deepEqual(sent[0].fields, ['publicCity']);
          await link('Review history').click();
          await page.getByText(/No reviews yet/).waitFor();
          await fit();
          await page.goBack();
          await page.locator('#corrections').waitFor();
          await link('Contact details').click();
          assert.equal(await phone.inputValue(), '9812345678');
          await link('Shop details').click();
          assert.equal(await draft.inputValue(), 'Keep this private draft');
          for (const anchor of ['shop-preview', 'edit-shop-profile']) {
            await link('Contact details').click();
            await page.getByRole('button', { name: 'Seller account menu' }).click();
            const menu = page.getByRole('dialog', { name: 'Seller account menu' });
            await menu.getByRole('link', { name: anchor === 'shop-preview' ? 'Preview shop' : 'Edit shop profile' }).click();
            await menu.waitFor({ state: 'hidden' });
            await page.locator('#' + anchor + ':focus').waitFor();
            assert.equal(await link('Shop details').getAttribute('aria-current'), 'location');
            assert.equal(await draft.inputValue(), 'Keep this private draft');
            assert.equal(await phone.inputValue(), '9812345678');
            await fit();
          }
          await page.goto('about:blank');
          await open('#holiday-heading');
          await page.getByRole('heading', { name: 'Holiday Mode' }).waitFor();
          await open('?limited=1#contacts');
          assert.equal(await link('Holiday mode').count(), 0);
          assert.equal(await link('Workshop').count(), 0);
          assert.equal(
            await link('Contact details').getAttribute('aria-current'),
            'location',
          );
          assert.deepEqual(errors, []);
          await page.close();
        });
    } finally {
      await browser.close();
    }
  } finally {
    f.dispose();
  }
});
