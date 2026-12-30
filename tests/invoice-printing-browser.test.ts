import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import { PDFDocument } from 'pdf-lib';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import {
  asActor,
  invoiceFixture,
  origin,
} from './helpers/invoice-printing-fixture';
import { controlPanel, saveControl } from '../lib/control-centre/management';
import { invoicePrintOptions } from '../lib/documents/invoice-print';

void test(
  'Super Admin paper and copy choices reach the approved buyer invoice on phone and desktop',
  { timeout: 120000 },
  async (t) => {
    const f = await invoiceFixture(t);
    const documentRow = f.invoices[0];
    const settings = await import('../app/api/admin/control-centre/route');
    const check =
      await import('../app/orders/[orderNumber]/managed-invoices/[id]/print-options/route');
    const bundle = await build({
      stdin: {
        sourcefile: 'invoice.tsx',
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ControlCentre} from './components/admin/control-centre';
      import {LiveManagedInvoiceDocumentView} from './components/commerce/live-managed-invoice-document';
      const data=window.fixture;
      createRoot(document.getElementById('root')).render(data.initial
        ? <div className="mx-auto max-w-4xl p-4"><ControlCentre {...data}/></div>
        : <LiveManagedInvoiceDocumentView {...data}/>);
      window.print=()=>{document.body.dataset.printed='yes'};
    `,
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'esm',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [
        {
          name: 'fixture',
          setup(b) {
            stubFixtureLink(b);
            b.onResolve({ filter: /^next\/navigation$/ }, () => ({
              path: 'nav',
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
    const css = (
      await postcss([tailwind()]).process(
        (await readFile('app/globals.css', 'utf8')).replace(
          "@import 'tailwindcss';",
          "@import 'tailwindcss' source(none);\n@source '../components';",
        ),
        { from: 'app/globals.css' },
      )
    ).css;
    const logo = await readFile('public/brand/hastabazaar-mark-192.png');
    const { chromium } = (await import(
      process.env.PLAYWRIGHT_MODULE || 'playwright'
    )) as typeof import('playwright');
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || chromium.executablePath(),
    });
    t.after(() => browser.close());
    const errors: string[] = [];
    for (const [width, size, points] of [
      [320, 'thermal', 283],
      [1366, 'A5', 420],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height: 880 } });
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.route('**/*', async (route) => {
        try {
          const req = route.request(),
            url = new URL(req.url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname === '/app.js')
            return route.fulfill({
              contentType: 'text/javascript',
              body: bundle.outputFiles[0].text,
            });
          if (url.pathname === '/style.css')
            return route.fulfill({ contentType: 'text/css', body: css });
          if (url.pathname === '/brand/hastabazaar-mark-192.png')
            return route.fulfill({ contentType: 'image/png', body: logo });
          if (req.isNavigationRequest()) {
            const admin = url.pathname === '/admin';
            asActor(admin ? 'reviewer' : 'customer');
            const data = admin
              ? { actor: 'reviewer', initial: await controlPanel(f.db) }
              : {
                  document: documentRow,
                  printing: await invoicePrintOptions(f.db, documentRow),
                };
            return route.fulfill({
              contentType: 'text/html',
              body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script>window.fixture=${JSON.stringify(data).replaceAll('<', '\\u003c')}</script><script type="module" src="/app.js"></script>`,
            });
          }
          const request = new Request(url, {
            method: req.method(),
            headers: req.headers(),
            body: req.postData(),
          });
          if (
            url.pathname === '/api/admin/control-centre' ||
            url.pathname === f.path + '/print-options'
          ) {
            const response =
              req.method() === 'POST'
                ? await settings.POST(request)
                : await check.GET(request, {
                    params: Promise.resolve(f.params),
                  });
            if (response.status !== 200)
              errors.push(await response.clone().text());
            return route.fulfill({
              status: response.status,
              contentType: 'application/json',
              body: await response.text(),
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
          'fits ' + width,
        );
      const invoice = page.locator('.shop-bill');
      await page.goto(origin + f.path);
      await invoice.waitFor();
      const original = await invoice.innerText();
      await page.emulateMedia({ media: 'print' });
      const approvedText = await invoice.innerText();
      const defaultPdf = await PDFDocument.load(
        await page.pdf({ preferCSSPageSize: true }),
      );
      assert.ok(Math.abs(defaultPdf.getPage(0).getWidth() - 595) < 3);
      await page.emulateMedia({ media: 'screen' });
      await page.goto(origin + '/admin');
      await button('Manage Shop invoice printing').click();
      await page.getByLabel('Availability').selectOption('on');
      await page.getByLabel('Invoice paper').selectOption(size);
      await page.getByLabel('Invoice copies').fill('2');
      await page
        .getByLabel('Reason for change')
        .fill('Check two copies on smaller paper.');
      await fit();
      await button('Preview change').click();
      await button('Confirm change').click();
      await page
        .getByText(/Shop invoice printing saved/)
        .waitFor()
        .catch((e) => {
          throw Error(errors.join(' ') || String(e));
        });
      await page.goto(origin + f.path);
      await invoice.waitFor();
      await fit();
      assert.equal(await invoice.innerText(), original);
      await button('Print or save as PDF').click();
      await page.waitForFunction(() => document.body.dataset.printed === 'yes');
      await page.emulateMedia({ media: 'print' });
      assert.equal(await invoice.count(), 2);
      const printed = await invoice.allInnerTexts();
      assert.equal(printed[0], printed[1]);
      assert.equal(
        printed[0].replace(/\s+/gu, ' '),
        approvedText.replace(/\s+/gu, ' '),
      );
      assert.match(printed[0], /PAN No. 123456789/);
      assert.match(printed[0], /The seller is responsible/);
      assert.equal(await page.locator('[data-invoice-qr]').count(), 2);
      assert.equal(await page.locator('[data-invoice-barcode]').count(), 2);
      await page.setViewportSize({
        width: size === 'thermal' ? 347 : 506,
        height: 800,
      });
      await fit();
      assert.ok(
        await invoice
          .first()
          .locator('.bill-scroll')
          .evaluate((node) => node.scrollWidth <= node.clientWidth),
      );
      const pdf = await PDFDocument.load(
        await page.pdf({ preferCSSPageSize: true }),
      );
      assert.ok(pdf.getPageCount() >= 2 && pdf.getPageCount() % 2 === 0);
      for (const p of pdf.getPages())
        assert.ok(Math.abs(p.getWidth() - points) < 3, 'width ' + p.getWidth());
      await page.emulateMedia({ media: 'screen' });
      await page.setViewportSize({ width, height: 880 });
      await page.evaluate(() => {
        delete document.body.dataset.printed;
        window.dispatchEvent(new Event('afterprint'));
      });
      const key = 'invoicePrinting',
        setting = (await controlPanel(f.db)).settings[key];
      await saveControl(f.db, 'reviewer', {
        key,
        rule: { ...setting.rule, mode: 'paused' },
        revision: setting.revision,
        currentStart: null,
        starts: null,
        reason: 'Restore one A4 copy.',
      });
      await button('Print or save as PDF').click();
      await page.getByText(/print settings changed/).waitFor();
      assert.equal(
        await page.locator('body').getAttribute('data-printed'),
        null,
      );
      await page.getByRole('link', { name: 'Reopen invoice' }).click();
      await invoice.waitFor();
      assert.equal(await invoice.innerText(), original);
      await page.close();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(f.records(), f.saved);
  },
);
