import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import type { Page } from 'playwright';
import { passivePdfFixture } from './helpers/passive-pdf';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import {
  conversionFixture,
  conversionBank,
  conversionListings,
} from './helpers/conversion-fixture';
import { upgradeFeePanel } from '../lib/managed-commerce/upgrade-fees';
import { conversionQueue } from '../lib/managed-commerce/conversion-queue';
import { controlPanel } from '../lib/control-centre/management';
import {
  incentiveDate,
  nepalDateTimeInput,
} from '../lib/incentives/presentation';

// The runtime marker selects native code against in-memory fixtures only.
// Every browser request is intercepted, including the synthetic sign-in.
const provider = {
  db: null as D1Database | null,
  storage: null as
    | Awaited<ReturnType<typeof conversionFixture>>['storage']
    | null,
  user: null as { userId: string; email: string } | null,
  practice: false,
};
Object.assign(globalThis, { conversionFixture: provider });
registerHooks({
  resolve(path, ctx, next) {
    const stub =
      path === 'cloudflare:workers'
        ? `const fixture=globalThis.conversionFixture;export const env={SECURITY_POLICY:{read:async()=>true,mark:async()=>{}},HASTABAZAAR_SECURITY_KEY:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'),get DB(){return fixture.db},get MEDIA(){return fixture.storage.MEDIA},get HASTABAZAAR_PRIVATE_MEDIA_KEYS(){return fixture.storage.HASTABAZAAR_PRIVATE_MEDIA_KEYS},get HASTABAZAAR_RUNTIME_ENV(){return fixture.practice?'local_staging':'production'},get APP_ORIGIN(){return fixture.practice?'http://localhost:3018':'https://hastabazaar.com'}}`
        : path === '@/app/auth'
          ? 'export async function getAuthenticatedUser(){return globalThis.conversionFixture.user}export const requireAuthenticatedUser=getAuthenticatedUser;'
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
  'real phone and desktop routes for protected settings, maker documents, correction, consent, fees and activation',
  { timeout: 180000 },
  async () => {
    const bundle = await build({
      stdin: {
        loader: 'tsx',
        resolveDir: process.cwd(),
        contents: `
 import React from 'react';import {createRoot} from 'react-dom/client';
 import {ControlCentre} from './components/admin/control-centre';
 import {UpgradeFees} from './components/admin/upgrade-fees';
 import {RegisteredTransitionForm} from './components/seller/registered-transition-form';
 import {ConversionQueue} from './components/admin/conversion-queue';
 import {RegisteredConversion} from './components/seller/registered-conversion';
 const View=location.pathname.endsWith('-queue')?ConversionQueue:location.pathname==='/settings'?ControlCentre:location.pathname==='/fees'?UpgradeFees:location.pathname==='/maker'?RegisteredTransitionForm:RegisteredConversion;
 createRoot(document.querySelector('main')).render(<View {...window.props}/>);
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
            b.onResolve({ filter: /^next\/navigation$/ }, () => ({
              path: 'nav',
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
    const transition =
      await import('../app/api/seller-applications/transition/route');
    const settings = await import('../app/api/admin/control-centre/route');
    const fees = await import('../app/api/admin/upgrade-fees/route');
    const staff =
      await import('../app/api/admin/managed-program/[id]/conversion/route');
    const owner =
      await import('../app/api/seller-applications/transition/conversion/route');
    const upload =
      await import('../app/api/seller-applications/transition/conversion/evidence/route');
    const download =
      await import('../app/api/admin/managed-program/[id]/conversion/evidence/route');
    const { hostedSessionHash, passwordRecord } =
      await import('../lib/auth/hosted-session');
    const { chromium } = (await import(
      process.env.PLAYWRIGHT_MODULE ?? 'playwright'
    )) as typeof import('playwright');
    const browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || undefined,
    });
    try {
      for (const width of [360, 1366])
        for (const mode of ['self', 'paid', 'waived', 'scheduled']) {
          const paid = mode === 'paid' || mode === 'scheduled';
          const ordinary = mode === 'self' || mode === 'paid';
          const withoutIdFile = mode === 'paid';
          const f = await conversionFixture(paid, ordinary, withoutIdFile);
          const page = await browser.newPage({
            viewport: { width, height: 920 },
            serviceWorkers: 'block',
          });
          const errors: string[] = [];
          try {
            const { db, sqlite, sellerId } = f;
            provider.db = db;
            provider.storage = f.storage;
            const credit = paid ? await conversionBank(f) : null;
            if (!paid) conversionListings(f, 21);
            const origin = 'http://localhost:3018';
            const proof = crypto.randomUUID(),
              cookie = 'hastabazaar_session=' + crypto.randomUUID(),
              now = Date.now();
            const credential = await passwordRecord(proof);
            sqlite.exec(`CREATE TABLE IF NOT EXISTS user_credentials(user_id TEXT PRIMARY KEY,password_hash TEXT,password_salt TEXT,password_version INTEGER,created_at INTEGER,updated_at INTEGER);
      CREATE TABLE IF NOT EXISTS user_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at INTEGER,created_at INTEGER,last_seen_at INTEGER);`);
            sqlite
              .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
              .run('reviewer', credential.hash, credential.salt, now, now);
            sqlite
              .prepare('INSERT INTO user_sessions VALUES(?,?,?,?,?)')
              .run(
                hostedSessionHash(new Headers({ cookie })),
                'reviewer',
                now + 600000,
                now,
                now,
              );
            provider.practice = true;
            assert.equal(
              (
                await owner.POST(
                  new Request(
                    origin + '/api/seller-applications/transition/conversion',
                    {
                      method: 'POST',
                      headers: {
                        origin,
                        'x-hastabazaar-actor': 'maker-user',
                        'content-type': 'application/json',
                      },
                      body: '{}',
                    },
                  ),
                )
              ).status,
              403,
            );
            if (ordinary) {
              const denied = await upload.POST(
                new Request(
                  origin +
                    '/api/seller-applications/transition/conversion/evidence',
                  {
                    method: 'POST',
                    headers: {
                      origin,
                      'x-hastabazaar-shop': sellerId,
                      'x-hastabazaar-actor': 'maker-user',
                    },
                    body: new FormData(),
                  },
                ),
              );
              assert.equal(denied.status, 403);
              assert.equal(f.objects.size, 0);
            }
            provider.practice = false;
            page.setDefaultTimeout(7500);
            page.on('pageerror', (e) => errors.push(e.message));
            let interruptPlan = mode === 'scheduled',
              interruptFees = !paid,
              interruptSubmit = paid,
              interruptUpload = ordinary;
            await page.route('**/*', async (route) => {
              const incoming = route.request(),
                url = new URL(incoming.url()),
                path = url.pathname;
              if (url.origin !== origin) return route.abort();
              try {
                if (incoming.isNavigationRequest()) {
                  const audience =
                    path === '/maker'
                      ? 'owner'
                      : !paid &&
                          (path === '/helper' || path === '/helper-queue')
                        ? 'admin'
                        : 'super_admin';
                  const actor = f.ctx(audience).actorId;
                  provider.user = {
                    userId: actor,
                    email: actor + '@local.hastabazaar.test',
                  };
                  const props =
                    path.endsWith('-queue') && audience !== 'owner'
                      ? {
                          native: true,
                          data: await conversionQueue(db, {
                            role: audience,
                            actorId: actor,
                            page: 1,
                            now: Date.now(),
                          }),
                        }
                      : path === '/settings'
                        ? { actor, initial: await controlPanel(db) }
                        : path === '/fees'
                          ? {
                              actor,
                              native: true,
                              initial: await upgradeFeePanel(
                                db,
                                Date.now(),
                                true,
                              ),
                            }
                          : path === '/maker'
                            ? { sellerId, ownerId: actor }
                            : {
                                actor,
                                sellerId,
                                audience,
                                initial: await f.read(audience),
                              };
                  return route.fulfill({
                    contentType: 'text/html',
                    body: `<!doctype html><link rel="stylesheet" href="/styles.css"><main class="mx-auto max-w-4xl p-4"></main><script>window.props=${JSON.stringify(props)}</script><script src="/app.js"></script>`,
                  });
                }
                if (path === '/styles.css')
                  return route.fulfill({ contentType: 'text/css', body: css });
                if (path === '/app.js')
                  return route.fulfill({
                    contentType: 'text/javascript',
                    body: bundle.outputFiles[0].text,
                  });
                if (!path.startsWith('/api/')) return route.abort();
                if (
                  path === '/api/seller-applications/transition' &&
                  incoming.method() === 'GET'
                ) {
                  const response = await transition.GET();
                  if (!response.ok)
                    errors.push(
                      'Transition GET ' +
                        response.status +
                        ' ' +
                        (await response.clone().text()),
                    );
                  return route.fulfill({
                    status: response.status,
                    contentType: 'application/json',
                    body: await response.text(),
                  });
                }
                if (
                  path ===
                  '/api/admin/managed-program/' +
                    sellerId +
                    '/conversion/evidence'
                ) {
                  assert.equal(incoming.method(), 'GET');
                  const response = await download.GET(
                    new Request(url, { headers: incoming.headers() }),
                    { params: Promise.resolve({ id: sellerId }) },
                  );
                  assert.equal(response.status, 200);
                  assert.match(
                    response.headers.get('cache-control') ?? '',
                    /no-store/,
                  );
                  assert.match(
                    response.headers.get('content-disposition') ?? '',
                    /attachment/,
                  );
                  return route.fulfill({
                    status: response.status,
                    headers: Object.fromEntries(response.headers),
                    body: Buffer.from(await response.arrayBuffer()),
                  });
                }
                if (
                  path ===
                  '/api/seller-applications/transition/conversion/evidence'
                ) {
                  assert.equal(incoming.method(), 'POST');
                  const response = await upload.POST(
                    new Request(url, {
                      method: 'POST',
                      headers: incoming.headers(),
                      body: new Uint8Array(incoming.postDataBuffer()!),
                    }),
                  );
                  if (interruptUpload && response.ok) {
                    interruptUpload = false;
                    return route.fulfill({
                      status: 503,
                      json: { error: 'Synthetic upload interruption' },
                    });
                  }
                  const body = await response.text();
                  if (!response.ok) errors.push(path + ' ' + body);
                  return route.fulfill({
                    contentType: 'application/json',
                    status: response.status,
                    body,
                  });
                }
                const req = new Request(url, {
                  method: 'POST',
                  headers:
                    path === '/api/admin/control-centre'
                      ? { ...incoming.headers(), cookie }
                      : incoming.headers(),
                  body: incoming.postData(),
                });
                const response =
                  path === '/api/admin/control-centre'
                    ? await settings.POST(req)
                    : path === '/api/admin/upgrade-fees'
                      ? await fees.POST(req)
                      : path.startsWith('/api/admin/')
                        ? await staff.POST(req, {
                            params: Promise.resolve({ id: sellerId }),
                          })
                        : await owner.POST(req);
                if (
                  response.ok &&
                  ((interruptPlan &&
                    path.endsWith('/conversion') &&
                    incoming.postDataJSON().action === 'schedule') ||
                    (interruptFees && path === '/api/admin/upgrade-fees') ||
                    (interruptSubmit &&
                      path ===
                        '/api/seller-applications/transition/conversion' &&
                      incoming.postDataJSON().action === 'submit'))
                ) {
                  if (incoming.postDataJSON().action === 'schedule')
                    interruptPlan = false;
                  interruptFees = false;
                  interruptSubmit = false;
                  return route.fulfill({
                    status: 503,
                    contentType: 'application/json',
                    body: JSON.stringify({ error: 'Synthetic lost response' }),
                  });
                }
                const body = await response.text();
                if (!response.ok) errors.push(path + ' ' + body);
                return route.fulfill({
                  contentType: 'application/json',
                  body,
                  status: response.status,
                });
              } catch (error) {
                errors.push(String(error));
                return route.abort();
              }
            });
            const go = async (path: string) => {
              await page.goto(origin + path);
            };
            const fits = async () =>
              assert.ok(
                await page.evaluate(
                  () => document.documentElement.scrollWidth <= innerWidth + 1,
                ),
              );
            const button = (name: string) =>
              page.getByRole('button', { name, exact: true });
            const activation = async (mode: 'on' | 'paused') => {
              await go('/settings');
              await button('Manage Registered shop activation').click();
              await page.getByLabel('Availability').selectOption(mode);
              await page
                .getByLabel('Reason for change')
                .fill(
                  mode === 'on'
                    ? 'Enable this isolated fictional shop.'
                    : 'Pause during the document review.',
                );
              await button('Preview change').click();
              const password = page.getByLabel('Your password');
              if (mode === 'on' || (await password.count()))
                await password.fill(proof);
              await button('Confirm change').click();
              await page
                .getByText(/Registered shop activation saved/)
                .waitFor();
            };
            await activation('on');
            if (paid) {
              await go('/settings');
              await button('Manage Registered seller fee payments').click();
              await page.getByLabel('Availability').selectOption('on');
              await page
                .getByLabel('Reason for change')
                .fill('Match verified fictional bank credits.');
              await button('Preview change').click();
              await page.getByLabel('Your password').fill(proof);
              await button('Confirm change').click();
              await page
                .getByText(/Registered seller fee payments saved/)
                .waitFor();
            }
            await go('/fees');
            await page.getByLabel('Staff help fee in NPR').fill('55');
            if (!paid) {
              await page.getByText('Waive both fees for chosen shops').click();
              await page.getByLabel(/Fictional Maker Studio/).check();
            }
            await page
              .getByLabel('Reason for this change')
              .fill(
                paid
                  ? 'Review the fictional assisted fee.'
                  : 'Waive fees for our fictional maker.',
              );
            await button('Review fees').click();
            await button('Save upgrade fees').click();
            if (!paid) {
              await page.getByText('Synthetic lost response').waitFor();
              await button('Review fees').click();
              await button('Save upgrade fees').click();
            }
            await page.getByText('Upgrade fees saved.').waitFor();
            assert.equal(
              (await upgradeFeePanel(db, Date.now(), true)).history.length,
              1,
            );
            await page.evaluate(() =>
              sessionStorage.setItem(
                'hastabazaar:registered-transition:maker-user:maker',
                'unreadable practice attempt',
              ),
            );
            await go('/maker');
            if (mode !== 'self') {
              await page.getByText('Ask a staff member for help').click();
              await page
                .getByLabel('Choose a helper')
                .selectOption(paid ? 'reviewer' : 'helper');
              await button('Invite helper').click();
              await page.getByText('Helper invited', { exact: true }).waitFor();
              await go('/helper-queue');
              const invite = page.getByRole('link', {
                name: /Send a preparation note/,
              });
              await invite.waitFor();
              assert.equal(
                await invite.getAttribute('href'),
                '/admin/sellers/' + sellerId + '#registered-conversion',
              );
              await fits();
              await go('/helper');
              assert.equal(await page.locator('input[type=file]').count(), 0);
              assert.equal(
                await page.getByRole('button', { name: /Download/ }).count(),
                0,
              );
              await page
                .getByLabel(/Note for the maker/)
                .fill('Check your current agreement first.');
              await button('Send preparation note').click();
              await page
                .getByText('Helper sent a note', { exact: true })
                .waitFor();
              if (!paid) {
                await go('/settings');
                await button(
                  'Manage Staff help with registered shop activation',
                ).click();
                await page.getByLabel('Availability').selectOption('paused');
                await page
                  .getByLabel('Reason for change')
                  .fill('Pause new staff notes.');
                await button('Preview change').click();
                await button('Confirm change').click();
                await page
                  .getByText(/Staff help with registered shop activation saved/)
                  .waitFor();
              }
              await go('/maker');
              await page
                .getByText(
                  paid ? /Staff help · NPR 55/ : /Staff help · Fee waived/,
                )
                .waitFor();
              if (!paid) {
                await page.getByText(/Staff help is paused/).waitFor();
                assert.ok(await button('Remove help').isEnabled());
                assert.equal(await button('Invite helper').count(), 0);
                await page
                  .getByText('Check your current agreement first.', {
                    exact: true,
                  })
                  .first()
                  .waitFor();
              }
            }
            if (ordinary) {
              await checkEvidence(
                page,
                go,
                fits,
                f,
                paid,
                withoutIdFile,
                activation,
              );
              await page
                .getByText(
                  paid ? /Staff help · NPR 55/ : /Self-service · Fee waived/,
                )
                .waitFor();
            } else {
              assert.equal(
                await page
                  .locator('form[data-form-id="seller.conversion-evidence"]')
                  .count(),
                0,
              );
            }
            await page.getByText(/Seller agreement ·/).click();
            await fits();
            await page.getByLabel(/I own this business/).check();
            await page.getByLabel(/I personally accept/).check();
            await button('Send registration request').click();
            await button('Confirm decision').click();
            if (paid) {
              await page
                .getByText('Synthetic lost response', { exact: false })
                .waitFor();
              await button('Send registration request').click();
              await button('Confirm decision').click();
            }
            await page
              .getByText('Waiting for Super Admin', { exact: true })
              .waitFor();
            await go('/review-queue');
            await page
              .getByRole('link', { name: /Review the request/ })
              .waitFor();
            await fits();
            await go('/review');
            if (ordinary) {
              await page.getByText('Check verified files').click();
              const [file] = await Promise.all([
                page.waitForEvent('download'),
                button('Download Business PAN certificate').click(),
              ]);
              assert.equal(file.suggestedFilename(), 'panCertificate.pdf');
            }
            await page
              .getByLabel(/Note for the maker/)
              .fill('I checked this fictional application.');
            await page.getByLabel(/I verified current registration/).check();
            if (!paid) {
              const listings = page.getByRole('checkbox', {
                name: /I checked price/,
              });
              assert.equal(await listings.count(), 10);
              for (const check of await listings.all()) await check.check();
              await button('Next listings').click();
              await button('Next listings').click();
              assert.equal(await listings.count(), 1);
              await listings.first().check();
              assert.ok(await button('Approve registration').isDisabled());
              await button('First unchecked listing').click();
              for (const check of await listings.all()) await check.check();
              assert.ok(await button('Approve registration').isEnabled());
              await button('Previous listings').click();
              assert.ok(await listings.first().isChecked());
            }
            await fits();
            await button(
              paid ? 'Approve and hold' : 'Approve registration',
            ).click();
            await button('Confirm decision').click();
            if (credit) {
              await page
                .getByText('Approved but payment is on hold', { exact: true })
                .waitFor();
              await page
                .getByText(/You can record the payment even if you approved/)
                .waitFor();
              assert.equal(
                await button('Match credit and activate').count(),
                0,
              );
              await go('/maker');
              await page.getByText(/SAMPLE-BANK-012/).waitFor();
              await fits();
              await credit({ actor: 'reviewer' });
              await go('/review');
              await page.getByText(/Finance found one verified/).waitFor();
              await fits();
              if (mode === 'scheduled') {
                const start = Date.now() + 600000;
                await page
                  .getByLabel(/Start in Nepal time/)
                  .fill(nepalDateTimeInput(start));
                const plan = async () => {
                  await button('Schedule activation').click();
                  await button('Confirm decision').click();
                };
                await plan();
                await page.getByText('Synthetic lost response').waitFor();
                await plan();
                await page
                  .getByText(/The scheduled time has not arrived/)
                  .waitFor();
                assert.equal(await button('Apply if due').count(), 0);
                assert.equal(
                  await button('Match credit and activate').count(),
                  0,
                );
                await fits();
                await go('/review-queue');
                await page
                  .getByRole('link', { name: /Check the planned date/ })
                  .waitFor();
                await go('/settings');
                await button('Manage Registered seller fee payments').click();
                await page.getByLabel('Availability').selectOption('paused');
                await page
                  .getByLabel('Reason for change')
                  .fill('Pause matching during the fictional bank review.');
                await button('Preview change').click();
                await button('Confirm change').click();
                await page
                  .getByText(/Registered seller fee payments saved/)
                  .waitFor();
                await go('/review');
                await page
                  .getByText(/Super Admin paused fee payments/)
                  .waitFor();
                assert.equal(await button('Apply if due').count(), 0);
                await go('/maker');
                await page
                  .getByText(/Super Admin paused fee payments/)
                  .waitFor();
                await page
                  .getByText(
                    'Approved for a later date · ' +
                      incentiveDate(start) +
                      ' Nepal time',
                    { exact: true },
                  )
                  .waitFor();
                assert.equal(
                  await page.getByText(/SAMPLE-BANK-012/).count(),
                  0,
                );
                await fits();
                await button('Cancel request').click();
                await page
                  .getByText(/Finance must review any bank credit separately/)
                  .waitFor();
                await button('Confirm decision').click();
                await page
                  .getByText('Request cancelled', { exact: true })
                  .waitFor();
                assert.equal(
                  sqlite
                    .prepare('SELECT COUNT(*) AS n FROM manual_receipt_uses')
                    .get()?.n,
                  0,
                );
                assert.equal(
                  sqlite
                    .prepare(
                      "SELECT COUNT(*) AS n FROM audit_logs WHERE subject_type='seller_conversion_timing'",
                    )
                    .get()?.n,
                  1,
                );
                assert.deepEqual(errors, []);
                continue;
              }
              await button('Match credit and activate').click();
              await button('Confirm decision').click();
              await page.getByText(/Finance matched the full fee/).waitFor();
            }
            await page
              .getByText('Registered seller account active', { exact: true })
              .waitFor();
            await go('/maker');
            await page
              .getByText('Registered seller account active', { exact: true })
              .waitFor();
            await fits();
            assert.deepEqual(errors, []);
          } catch (error) {
            throw Error(
              'Width ' +
                width +
                ' ' +
                mode +
                ' at ' +
                page.url() +
                ' ' +
                errors.join(', ') +
                ' ' +
                String(error),
            );
          } finally {
            await page.close();
            f.sqlite.close();
          }
        }
    } finally {
      await browser.close();
    }
  },
);

async function checkEvidence(
  page: Page,
  go: (path: string) => Promise<void>,
  fits: () => Promise<void>,
  fixture: Awaited<ReturnType<typeof conversionFixture>>,
  vat: boolean,
  withoutIdFile: boolean,
  activation: (mode: 'on' | 'paused') => Promise<void>,
) {
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true });
  const decide = async (name: string) => {
    await button(name).click();
    await button('Confirm decision').click();
  };
  const form = page.locator('form[data-form-id="seller.conversion-evidence"]');
  const proof = (kind: string) => ({
    name: kind + '.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(passivePdfFixture('Fictional ' + kind)),
  });
  const registration = form.getByLabel('Registration number');
  const pan = form.getByLabel(/Business PAN ·/);
  const documents = [
    ['businessRegistration', 'Business registration certificate'],
    ['panCertificate', 'Business PAN certificate'],
    ...(vat ? [['vatCertificate', 'VAT certificate']] : []),
    ...(withoutIdFile ? [['representativeIdentity', 'Government ID']] : []),
  ];
  await form.waitFor();
  assert.equal(await page.getByLabel(/I personally accept/).count(), 0);
  await form.getByLabel(/Office that registered/).fill('Fictional office');
  await registration.fill('Fictional office copy');
  await pan.fill('11111111');
  await form
    .getByLabel(/registered for VAT/)
    .selectOption(vat ? 'BOTH' : 'PAN');
  // Ask only makers who have no saved ID file to supply it here.
  assert.equal(
    await form.locator('input[type=file]').count(),
    documents.length,
  );
  for (const [kind, label] of documents)
    await form.getByLabel(label).setInputFiles(proof(kind));
  await fits();
  await button('Send documents for review').click();
  assert.equal(
    await pan.evaluate((el: HTMLInputElement) => el.validity.valid),
    false,
  );
  assert.equal(fixture.objects.size, 0);
  await pan.fill('111111111');
  await button('Send documents for review').click();
  await button('Go back').click();
  assert.equal(fixture.objects.size, 0);
  await decide('Send documents for review');
  await page.getByText(/Synthetic upload interruption/).waitFor();
  await decide('Send documents for review');
  await page.getByText(/Documents sent. Wait for a Super Admin/).waitFor();
  assert.equal(fixture.objects.size, documents.length);
  for (const { body } of fixture.objects.values()) {
    assert.equal(Buffer.from(body).includes('Fictional'), false);
    assert.equal(Buffer.from(body).includes('%PDF-'), false);
  }
  assert.equal(await form.count(), 0);
  assert.equal(await button('Invite helper').count(), 0);
  assert.equal(await page.getByLabel(/I personally accept/).count(), 0);
  assert.ok(await button('Cancel request').isEnabled());
  if (vat) assert.ok(await button('Remove help').isEnabled());
  await fits();
  await go('/review-queue');
  await page.getByRole('link', { name: /Check business documents/ }).waitFor();
  assert.equal(await page.getByText(/Fictional office|111111111/).count(), 0);
  await go('/review');
  await page.getByText('Fictional office copy', { exact: true }).waitFor();
  assert.ok(await button('Verify documents').isDisabled());
  assert.equal(await button('Approve registration').count(), 0);
  await fits();
  if (!vat) {
    await activation('paused');
    await go('/review');
    await page.getByText(/Super Admin paused document checks/).waitFor();
    assert.equal(await button('Verify documents').count(), 0);
    assert.ok(await button('Ask for document changes').isEnabled());
    await fits();
  }
  await page
    .getByLabel(/Note for the maker/)
    .fill('Use the registration number on the certificate.');
  await decide('Ask for document changes');
  await page
    .getByText(/Decision saved|Please correct your documents/)
    .first()
    .waitFor();
  await go('/maker');
  if (!vat) {
    await page.getByText(/New requests and activation are paused/).waitFor();
    assert.equal(await form.count(), 0);
    assert.ok(await button('Cancel request').isEnabled());
    await activation('on');
    await go('/maker');
  }
  await form.waitFor();
  await page
    .getByText(/Use the registration number on the certificate/)
    .first()
    .waitFor();
  assert.equal(await registration.inputValue(), 'Fictional office copy');
  assert.equal(await pan.inputValue(), '111111111');
  assert.equal(await form.locator('input[type=file]:required').count(), 0);
  await registration.fill('SAMPLE-REG-001');
  await fits();
  await decide('Send corrected documents');
  await page.getByText(/Documents sent. Wait for a Super Admin/).waitFor();
  await go('/review');
  await page.getByText('SAMPLE-REG-001', { exact: true }).waitFor();
  const verified = page.getByLabel(/I checked each file/);
  for (const [kind, label] of documents) {
    assert.ok(await verified.isDisabled());
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      button('Download ' + label).click(),
    ]);
    assert.equal(file.suggestedFilename(), kind + '.pdf');
    const chunks: Buffer[] = [];
    for await (const part of await file.createReadStream())
      chunks.push(Buffer.from(part));
    assert.deepEqual(Buffer.concat(chunks), proof(kind).buffer);
  }
  await verified.check();
  await page
    .getByLabel(/Note for the maker/)
    .fill('The business matches the saved owner and bank.');
  await fits();
  await decide('Verify documents');
  await page
    .getByText(/Decision saved|Business documents verified/)
    .first()
    .waitFor();
  await go('/maker');
  await page
    .getByText('Business documents verified', { exact: true })
    .first()
    .waitFor();
  assert.equal(await page.getByLabel(/I own this business/).isChecked(), false);
  assert.equal(await page.getByLabel(/I personally accept/).isChecked(), false);
  await page.getByLabel(/I personally accept/).check();
  await button('Correct a business document').click();
  assert.equal(await button('Send registration request').count(), 0);
  await button('Discard edits and keep verified documents').click();
  assert.equal(await page.getByLabel(/I personally accept/).isChecked(), false);
  assert.equal(
    await page.evaluate(() =>
      (JSON.stringify(sessionStorage) + JSON.stringify(localStorage)).includes(
        'SAMPLE-REG-001',
      ),
    ),
    false,
  );
  assert.equal(
    fixture.sqlite
      .prepare(
        'SELECT participation_route AS route FROM seller_participation_profiles WHERE seller_id=?',
      )
      .get(fixture.sellerId)?.route,
    'managed_maker',
  );
}
