import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { temporaryScreenshots } from './helpers/temporary-screenshots';
import { origin, path, serviceFixture } from './helpers/service-checks-fixture';

void test(
  'Super Admin opens service checks, tests payment and email and returns to the exact setting on phone, tablet and desktop',
  { timeout: 180_000 },
  async (t) => {
    const screenshot = await temporaryScreenshots(t);
    const f = await serviceFixture();
    t.after(f.dispose);
    const { controlPanel } = await import('../lib/control-centre/management');
    const initial = await controlPanel(f.db);
    const view = await f.read();
    assert.ok(view.setup.station);
    // An empty observation list returns null even though TypeScript infers
    // a number from observations[0] in the health repository.
    type HostedView = Omit<typeof view, 'sender'> & {
      sender:
        | typeof view.sender
        | { state: 'action_needed'; lastObservedAt: null };
    };
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: 'tsx',
        contents: `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ControlCentre} from './components/admin/control-centre';
      import {ServiceChecks} from './components/admin/service-checks';
      const {actor,view,initial}=window.fixture;
      const service=location.pathname.endsWith('/service-checks');
      const task=new URL(location.href).searchParams.get('task');
      createRoot(document.querySelector('main')).render(<>
        <h1 className="section-title">{service?'Service checks':'Control Centre'}</h1>
        {service?<ServiceChecks actor={actor} view={view}/>:<ControlCentre actor={actor} initial={initial} setup={view.setup} showSetup={true} setupTask={task}/>}
      </>);`,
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
                'export function useRouter(){return {refresh(){location.reload()}}}',
            }));
          },
        },
      ],
    });
    const css =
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
      executablePath: process.env.CHROME_PATH,
    });
    t.after(() => browser.close());
    for (const width of [320, 768, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 920 } });
      const errors: string[] = [];
      let denied = false;
      let hosted: HostedView | undefined;
      const posted: string[] = [];
      page.setDefaultTimeout(9000);
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (
          ['warning', 'error'].includes(m.type()) &&
          !m.text().includes('403')
        )
          errors.push(m.text());
      });
      await page.route('**/*', async (r) => {
        const req = r.request();
        const url = new URL(req.url());
        if (url.origin !== origin) return r.abort();
        if (
          req.isNavigationRequest() &&
          (url.pathname === path || url.pathname === '/admin/control-centre')
        ) {
          return r.fulfill({
            contentType: 'text/html',
            body:
              '<!doctype html><title>Control Centre</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
              css +
              '</style><main class="mx-auto max-w-5xl p-4"></main><script>window.fixture=' +
              JSON.stringify({
                actor: f.actor,
                initial,
                view: hosted ?? view,
              }).replaceAll('<', '\\u003c') +
              '</script><script type="module" src="/fixture.js"></script>',
          });
        }
        if (url.pathname === '/fixture.js')
          return r.fulfill({
            contentType: 'application/javascript',
            body: bundle.outputFiles[0].text,
          });
        if (url.pathname === '/api' + path && req.method() === 'POST') {
          const data = req.postDataJSON();
          posted.push(data.task);
          const headers = req.headers();
          if (denied) headers['x-hastabazaar-actor'] = 'previous-user';
          const res = await f.POST(
            new Request(req.url(), {
              headers,
              method: 'POST',
              body: req.postData(),
            }),
          );
          return r.fulfill({
            status: res.status,
            contentType: 'application/json',
            body: await res.text(),
          });
        }
        errors.push(url.pathname);
        return r.abort();
      });
      const link = (name: string) =>
        page.getByRole('link', { name, exact: true });
      const button = (name: string) =>
        page.getByRole('button', { name, exact: true });
      const fits = async () => {
        assert.ok(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              !!document.querySelector('main h1') &&
              !document.querySelector(
                'vite-error-overlay,nextjs-portal,[data-nextjs-dialog-overlay]',
              ),
          ),
        );
      };
      hosted = {
        ...view,
        local: false,
        mail: null,
        payment: null,
        sender: { state: 'action_needed', lastObservedAt: null },
        setup: {
          ...view.setup,
          practiceRegistrations: false,
          receivingAccount: false,
          bankOrders: false,
          station: { ...view.setup.station, openBins: 0 },
          shipping: { weights: true, returns: true, couriers: 0 },
        },
      };
      await page.goto(origin + path);
      await page
        .getByText('Registration is unavailable here.', { exact: false })
        .waitFor();
      assert.equal(await page.getByText(/Practice only[.]/).count(), 0);
      assert.equal(await button('Test payment').count(), 0);
      assert.equal(await button('Test email').count(), 0);
      await page.getByText(/The first check is overdue/).waitFor();
      assert.equal(
        await page.getByText(/No recent email service check/).count(),
        0,
      );
      await fits();
      hosted.separateMailLog = true;
      await page.goto(origin + path);
      await page.getByText(/Staging keeps a separate email log/).waitFor();
      assert.equal(
        await page.getByText(/The first check is overdue/).count(),
        0,
      );
      assert.equal(await button('Test payment').count(), 0);
      assert.equal(await button('Test email').count(), 0);
      await page.getByText(/Keep registration free until/).waitFor();
      await page.getByText(/Leave review points off until/).waitFor();
      await page.getByText(/Set up an open site and bin/).waitFor();
      await page.getByText(/Use an empty parcel/).waitFor();
      await page.getByText('Manual couriers with tracking · 0').waitFor();
      await page.getByText(/Set up a manual courier/).waitFor();
      await page.getByText(/We could not confirm bank transfers/).waitFor();
      await page.getByText(/Never send real money for a test/).waitFor();
      for (const [name, target] of [
        ['Sites and bins', '/admin/orders/custody#locations'],
        ['Couriers', '/admin/orders/delivery-partners'],
        [
          'Company bank accounts',
          '/admin/business-settings#company-bank-accounts',
        ],
        ['Open payments', '/admin/payments'],
        ['Fees and waivers', '/admin/upgrade-fees'],
        ['Loyalty programme', '/admin/loyalty'],
      ]) {
        assert.equal(await link(name).getAttribute('href'), target);
      }
      await fits();
      // A saved regular sender check cannot confirm the separate QA job.
      hosted.sender = { state: 'healthy', lastObservedAt: view.now - 60_000 };
      hosted.setup = {
        ...hosted.setup,
        bankOrders: true,
        receivingAccount: true,
        feeRecords: 'ready',
        feeLedger: true,
        pointRecords: 'ready',
        rewardLedger: true,
        station: { ...view.setup.station, openBins: 1 },
        shipping: { weights: true, returns: true, couriers: 1 },
      };
      await page.goto(origin + path);
      await page.getByText(/Saved email check · Working/).waitFor();
      await page.getByText(/Staging keeps a separate email log/).waitFor();
      await page.getByText('Manual couriers with tracking · 1').waitFor();
      await page.getByText(/Both sets of records passed/).waitFor();
      assert.equal(await page.getByText(/Set up a manual courier/).count(), 0);
      assert.equal(
        await page.getByText(/Set up an open site and bin/).count(),
        0,
      );
      assert.equal(
        await page.getByText(/could not confirm bank transfers/).count(),
        0,
      );
      assert.equal(
        await page.getByText(/Keep registration free until/).count(),
        0,
      );
      assert.equal(
        await page.getByText(/Leave review points off until/).count(),
        0,
      );
      assert.equal(await button('Test payment').count(), 0);
      assert.equal(await button('Test email').count(), 0);
      assert.deepEqual(posted, []);
      await fits();
      hosted = undefined;
      await page.goto(origin + '/admin/control-centre?view=setup');
      await link('Open service checks').click();
      await page
        .getByRole('heading', { name: 'Service checks', exact: true })
        .waitFor();
      assert.equal(page.url(), origin + path);
      await page.getByText(/Practice only[.]/).waitFor();
      assert.equal(
        await page.getByText(/The first check is overdue/).count(),
        0,
      );
      assert.equal(await page.getByRole('region').count(), 4);
      assert.equal(
        await page.getByText('Update missing', { exact: true }).count(),
        2,
      );
      assert.equal(
        await link('Open equipment check').getAttribute('href'),
        '/admin/orders/inventory#station',
      );
      assert.equal(
        await link('Check documents').getAttribute('href'),
        '/admin/proof-maintenance',
      );
      assert.equal(
        await link('Email delivery').getAttribute('href'),
        '/admin/business-emails',
      );
      await fits();
      await page.screenshot({
        path: screenshot('hb-services', width),
      });
      await link('Payment and email').click();
      await button('Test payment').focus();
      await page.keyboard.press('Enter');
      await page.getByText(/Payment test passed/).waitFor();
      await button('Test email').click();
      await page.getByText(/No email was sent/).waitFor();
      await fits();
      await page
        .getByText(/Payment test passed/)
        .evaluate((node) =>
          window.scrollBy(0, node.getBoundingClientRect().top - 24),
        );
      await page.screenshot({
        path: screenshot('hb-services-result', width),
      });
      assert.deepEqual(errors, []);
      denied = true;
      await button('Test email again').click();
      await page
        .getByRole('alert')
        .filter({ hasText: 'Reopen Service checks' })
        .waitFor();
      assert.equal(await page.getByText(/No email was sent/).count(), 0);
      assert.deepEqual(posted, ['payment', 'email', 'email']);
      await link('Points settings').click();
      await button('Manage Points for verified reviews').waitFor();
      assert.equal(
        new URL(page.url()).searchParams.get('task'),
        'reviewRewards',
      );
      await fits();
      await button('Features').click();
      assert.equal(new URL(page.url()).searchParams.has('task'), false);
      assert.equal(new URL(page.url()).hash, '');
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);
