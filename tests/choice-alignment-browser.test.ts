import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { chromium } from 'playwright';
import { stubFixtureLink } from './helpers/browser-fixture-link';

void test('choices line up with their first line on small and large screens', async () => {
  const bundle = await build({
    bundle: true,
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'choices',
        setup(b) {
          stubFixtureLink(b);
          b.onResolve(
            { filter: /^(next\/navigation|@\/lib\/auth\/staff)$/ },
            (args) => ({ path: args.path, namespace: 'fixture' }),
          );
          b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: `
        export const requireStaffPage = async () => ({role:'super_admin'});
        export const useRouter = () => ({});
        export function redirect(){throw Error('Unexpected redirect')}
      `,
          }));
        },
      },
    ],
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import BackupTransferPage from './app/admin/backup-transfer/page';
      import { SellerBankReview } from './components/admin/seller-bank-review';
      import { ProtectedChangeRequestForm } from './components/seller/protected-change-request-form';
      import { CatalogueFilters } from './components/catalog/catalog-filters';
      import { ShopReport } from './components/catalog/shop-report';
      import { ConfiguredFields } from './components/forms/configured-fields';
      import { ProductGiftOccasions } from './components/seller/product-gift-occasions';
      BackupTransferPage({}).then(backup=>createRoot(document.body).render(<>
        <div className="admin-shell">
          <aside className="admin-rail" />
          <main className="admin-workspace min-w-0">
            {backup}
            <SellerBankReview actorId="fictional" sellerId="example" revision="1"/>
          </main>
        </div>
        <div className="seller-shell p-4">
          <ProtectedChangeRequestForm accountId="example" kind="bank" fields={[]} identityRevision={1} bankRevision={1} />
          <ProductGiftOccasions selectedIds={[]} onChange={()=>{}} example="Birthday" required={false}
            occasions={[{id:"one",nameEn:"A gift for a friend moving into their first home"}]}/>
        </div>
        <div className="p-4">
          <ConfiguredFields config={{formId:'account.profile', version:1, fields:[{
            id:'confirm',key:'confirm',type:'checkbox',label:'I have checked the details on this form and want to keep my changes',
            status:'active',order:1,required:true,helpText:'You can update your details later.'
          }]}} baseKeys={[]}/>
          <CatalogueFilters query="" categories={[{id:'one',slug:'one',nameEn:'Handwoven scarves and embroidered wool hats'},{id:'two',slug:'two',nameEn:'Cups'}]}
            occasions={[]} selectedCategories={[]} selectedOccasions={[]} sort="newest" config={{formId:'catalog.filters',fields:[]}}/>
          <ShopReport shopId="fictional"/>
        </div>
      </>));
    `,
    },
  });
  const styles = await postcss([tailwind()]).process(
    (await readFile('app/globals.css', 'utf8')).replace(
      "@import 'tailwindcss';",
      "@import 'tailwindcss' source(none);\n@source '../components';\n@source '../app';",
    ),
    { from: 'app/globals.css' },
  );
  const css = [
    styles.css,
    ...(await Promise.all(
      ['workspace', 'redesign', 'today-redesign'].map((f) =>
        readFile('app/admin/' + f + '.css', 'utf8'),
      ),
    )),
  ].join('\n');
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH,
  });
  try {
    for (const width of [320, 1280]) {
      const page = await browser.newPage({
        viewport: { width, height: 840 },
        offline: true,
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(4500);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (['error', 'warning'].includes(m.type())) errors.push(m.text());
      });
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/')
          return route.fulfill({
            contentType: 'text/html',
            body:
              '<!doctype html><title>Choice alignment</title><style>' +
              css +
              '</style><body><script src="/ui.js"></script></body>',
          });
        if (path === '/ui.js')
          return route.fulfill({
            contentType: 'text/javascript',
            body: bundle.outputFiles[0].text,
          });
        if (path === '/api/admin/backup-transfer')
          return route.fulfill({ json: { ready: true } });
        if (path === '/api/account/shop-reports')
          return route.fulfill({ json: { actor: 'buyer' } });
        if (
          /^\/components\/admin\/fonts\/(fraunces|instrument-sans)\.woff2$/.test(
            path,
          )
        )
          return route.fulfill({ path: path.slice(1) });
        return route.abort();
      });
      await page.goto('https://choice.test/');
      assert.equal(await page.title(), 'Choice alignment');
      await page.getByRole('button', { name: 'Report this shop' }).click();
      await page.getByRole('radio').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const controls = page.locator(
        'label > input:is([type=checkbox], [type=radio])',
      );
      const rows = await controls.evaluateAll((inputs) =>
        inputs.map((input) => {
          const label = input.parentElement!;
          const box = input.getBoundingClientRect();
          // Measure the text itself, including plain text nodes without a wrapper.
          const text = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
          let node = text.nextNode();
          while (node && !node.textContent?.trim()) node = text.nextNode();
          const range = document.createRange();
          range.selectNodeContents(node!);
          const lines = range.getClientRects();
          return {
            name: label.textContent,
            size: box.width,
            height: box.height,
            delta: box.y + box.height / 2 - lines[0].y - lines[0].height / 2,
            lines: lines.length,
            gap: lines[0].left - box.right,
            target: label.clientHeight,
          };
        }),
      );
      for (const row of rows) {
        const context = width + 'px ' + row.name;
        assert.ok(row.size >= 16 && row.size === row.height, context);
        assert.ok(Math.abs(row.delta) <= 1 && row.gap >= 8, context);
      }
      const backups = rows.filter((row) => row.name?.startsWith('I will keep'));
      assert.equal(backups.length, 2);
      assert.ok(backups.every((row) => row.size === 16 && row.target >= 44));
      assert.equal(backups[0].lines > 1, width === 320);
      assert.ok(
        (await page.locator('#backup-passphrase').boundingBox())!.height >= 44,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      for (const text of [
        'I will keep this passphrase',
        'I will keep the key recovery',
        'I checked the ID',
        'The current account',
        'Handwoven scarves',
        'The shop asked me',
        'I have checked the details',
      ]) {
        const label = page.locator('label').filter({ hasText: text });
        await label.click();
        assert.ok(await label.locator('input').isChecked(), text);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
