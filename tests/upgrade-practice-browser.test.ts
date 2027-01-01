import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { stubFixtureLink } from './helpers/browser-fixture-link';
import { registeredConsent } from '../lib/sellers/selling-consent';
import { earnedMaker } from './helpers/company-store-financial-fixture';
import { upgradeFeePanel } from '../lib/managed-commerce/upgrade-fees';
import { staffUpgradeHelp } from '../lib/managed-commerce/upgrade-assistance';
import { getManagedProgramWorkspace } from '../lib/managed-commerce/program-workspace';
import { applyDueRouteTransitions } from '../lib/managed-commerce/registered-transition';
import { controlPanel } from '../lib/control-centre/management';
import { getUpgradeReview } from '../lib/managed-commerce/upgrade-review';

declare global {
  var practiceDb: D1Database;
  var practiceIdentity: { userId: string; email: string };
}
registerHooks({
  resolve(specifier, context, next) {
    const source =
      specifier === 'cloudflare:workers'
        ? `export const env={get DB(){return globalThis.practiceDb},HASTABAZAAR_RUNTIME_ENV:'local_staging',APP_ORIGIN:'http://localhost:3018'}`
        : specifier === '@/app/auth'
          ? `export async function getAuthenticatedUser(){return globalThis.practiceIdentity};export async function requireAuthenticatedUser(){return globalThis.practiceIdentity}`
          : specifier === 'next/navigation'
            ? `export function redirect(path){throw new Error(path)}`
            : null;
    return source
      ? {
          url: 'data:text/javascript,' + encodeURIComponent(source),
          shortCircuit: true,
        }
      : next(specifier, context);
  },
});

// The browser never reaches the local preview. Only the identity provider and
// published form config fetches are stubbed. Each mutation uses its real route.
void test(
  'practice upgrade from fee editor through named help, personal agreement, approval and simulated receipt at phone and desktop widths',
  { timeout: 120000 },
  async () => {
    const bundle = await build({
      stdin: {
        loader: 'tsx',
        resolveDir: process.cwd(),
        sourcefile: 'upgrade.tsx',
        contents: `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {UpgradeFees} from './components/admin/upgrade-fees';
  import {UpgradeHelp} from './components/admin/upgrade-help';
  import {RegisteredTransitionForm} from './components/seller/registered-transition-form';
  import {ManagedProgramReview} from './components/admin/managed-program-review';
  import {UpgradeCheck} from './components/seller/upgrade-review';
  import {ControlCentre} from './components/admin/control-centre';
  const View={'/controls':ControlCentre,'/check':UpgradeCheck,'/fees':UpgradeFees,'/maker':RegisteredTransitionForm,'/helper':UpgradeHelp,'/review':ManagedProgramReview}[location.pathname];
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
              path: 'navigation',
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
    const api = await import('../app/api/seller-applications/transition/route');
    const actions =
      await import('../app/api/seller-applications/transition/actions/route');
    const fees = await import('../app/api/admin/upgrade-fees/route');
    const suggest =
      await import('../app/api/admin/managed-program/[id]/assistance/route');
    const review = await import('../app/api/admin/managed-program/[id]/route');
    const controls = await import('../app/api/admin/control-centre/route');
    const requestCheck =
      await import('../app/api/seller-applications/transition/readiness/route');
    const reviewCheck =
      await import('../app/api/admin/managed-program/[id]/readiness/route');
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
      for (const width of [360, 1366]) {
        const f = await earnedMaker();
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          serviceWorkers: 'block',
        });
        page.setDefaultTimeout(8000);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        try {
          const { db, sqlite, sellerId } = f;
          globalThis.practiceDb = db;
          sqlite.exec(`INSERT INTO users(id,email,display_name,status,created_at,updated_at) VALUES('helper','helper@local.hastabazaar.test','Fictional helper','active',1,1);
     INSERT INTO user_roles(user_id,role,assigned_at) VALUES('helper','admin',1);
     UPDATE users SET auth_subject=id WHERE id IN ('maker-user','reviewer','helper');`);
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
          for (const formId of [
            'seller.managed-transition-request',
            'staff.managed-transition-decision',
          ]) {
            sqlite
              .prepare(`INSERT INTO form_config_versions(id,form_id,version,revision,status,config_json,reason,created_by,created_at,updated_by,updated_at,published_by,published_at,last_request_id)
      VALUES(?,?,1,1,'published',?,'Fictional form','reviewer',1,'reviewer',1,'reviewer',1,?)`)
              .run(
                formId + '-v1',
                formId,
                JSON.stringify({ formId, fields: [] }),
                formId + '-publish',
              );
          }
          for (const kind of [
            'bank_verification',
            'business_registration',
            'pan_certificate',
          ]) {
            const id = 'transition-' + kind;
            sqlite
              .prepare(`INSERT INTO seller_documents(id,seller_id,kind,object_key,original_name,mime_type,size_bytes,status,uploaded_at)
       VALUES(?,?,?,?,?,'application/pdf',100,'pending',?)`)
              .run(
                id,
                sellerId,
                kind,
                'private/seller-documents/' + sellerId + '/' + id,
                'SAMPLE.pdf',
                f.financialNow,
              );
          }
          const origin = 'http://localhost:3018';
          const context = { params: Promise.resolve({ id: sellerId }) };
          const go = async (path: string) => {
            const userId = path === '/maker' ? f.actorId : 'reviewer';
            globalThis.practiceIdentity = {
              userId,
              email: userId + '@local.hastabazaar.test',
            };
            await page.goto(origin + path);
          };
          await page.route('**/*', async (route) => {
            try {
              const request = route.request();
              const url = new URL(request.url()),
                path = url.pathname;
              if (url.origin !== origin) return route.abort();
              if (request.isNavigationRequest()) {
                const props =
                  path === '/controls'
                    ? { actor: 'reviewer', initial: await controlPanel(db) }
                    : path === '/check'
                      ? {
                          staff: true,
                          sellerId,
                          actor: 'reviewer',
                          initial: await getUpgradeReview(db, {
                            actorId: 'reviewer',
                            sellerId,
                            staff: true,
                            environment: f.context.environment,
                            now: Date.now(),
                          }),
                        }
                      : path === '/fees'
                        ? {
                            actor: 'reviewer',
                            initial: await upgradeFeePanel(db),
                          }
                        : path === '/helper'
                          ? {
                              actor: 'reviewer',
                              sellerId,
                              help: await staffUpgradeHelp(db, {
                                actorId: 'reviewer',
                                sellerId,
                                environment: f.context.environment,
                                now: Date.now(),
                              }),
                            }
                          : path === '/review'
                            ? {
                                transitionReviewer: 'reviewer',
                                sellerId,
                                workspace: await getManagedProgramWorkspace(
                                  db,
                                  sellerId,
                                ),
                              }
                            : { sellerId, ownerId: f.actorId };
                return route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><link rel="stylesheet" href="/styles.css"><main style="max-width:900px;padding:12px"></main>
        <script>window.props=${JSON.stringify(props)}</script><script src="/app.js"></script>`,
                });
              }
              if (path === '/styles.css')
                return route.fulfill({ contentType: 'text/css', body: css });
              if (path === '/app.js')
                return route.fulfill({
                  contentType: 'text/javascript',
                  body: bundle.outputFiles[0].text,
                });
              if (path.startsWith('/api/forms/'))
                return route.fulfill({
                  json: {
                    config: {
                      formId: path.slice(11),
                      version: 1,
                      publishedAt: 1,
                      fields: [],
                    },
                  },
                });
              if (!path.startsWith('/api/')) return route.abort();
              const bytes = request.postDataBuffer();
              const mutation = new Request(url, {
                headers:
                  path === '/api/admin/control-centre'
                    ? { ...request.headers(), cookie }
                    : request.headers(),
                method: request.method(),
                body: bytes ? new Uint8Array(bytes) : null,
              });
              const response =
                path === '/api/admin/control-centre'
                  ? await controls.POST(mutation)
                  : path === '/api/seller-applications/transition/readiness'
                    ? await requestCheck.POST(mutation)
                    : path === '/api/admin/managed-program/maker/readiness'
                      ? await reviewCheck.POST(mutation, context)
                      : path === '/api/admin/upgrade-fees'
                        ? await fees.POST(mutation)
                        : path.endsWith('/assistance')
                          ? await suggest.POST(mutation, context)
                          : path.endsWith('/actions')
                            ? await actions.POST(mutation)
                            : path.startsWith('/api/admin/')
                              ? await review.POST(mutation, context)
                              : request.method() === 'GET'
                                ? await api.GET()
                                : await api.POST(mutation);
              const body = await response.text();
              if (!response.ok)
                errors.push(path + ' ' + response.status + ' ' + body);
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
          const fits = async () =>
            assert.ok(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth + 1,
              ),
              'Overflow at ' + page.url() + ' width ' + width,
            );
          const confirm = async (name: string) =>
            page
              .getByRole('dialog')
              .getByRole('button', { name, exact: true })
              .click();
          const direct = (path: string, actor: string, body = {}) =>
            new Request(origin + path, {
              method: 'POST',
              headers: {
                origin,
                'x-hastabazaar-actor': actor,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(body),
            });
          globalThis.practiceIdentity = {
            userId: 'helper',
            email: 'helper@local.hastabazaar.test',
          };
          assert.equal(
            (await fees.POST(direct('/api/admin/upgrade-fees', 'helper')))
              .status,
            403,
          );
          assert.equal(
            (
              await reviewCheck.POST(
                direct('/api/admin/managed-program/maker/readiness', 'helper'),
                context,
              )
            ).status,
            403,
          );
          const button = (name: string) =>
            page.getByRole('button', { name, exact: true });
          const switchCheck = async (enabled: boolean) => {
            await go('/controls');
            await button('Manage Registered seller readiness review').click();
            await page
              .getByLabel('Availability')
              .selectOption(enabled ? 'on' : 'off');
            await page
              .getByLabel('Reason for change')
              .fill('Check this fictional maker');
            await button('Preview change').click();
            if (enabled) await page.getByLabel('Your password').fill(proof);
            await fits();
            await button('Confirm change').click();
            await page
              .getByText('Registered seller readiness review saved.', {
                exact: false,
              })
              .waitFor();
          };
          await switchCheck(true);
          await go('/maker');
          await page.getByLabel('Who are you?').selectOption('owner');
          await page.getByLabel(/I can act for this business\. I ask/).check();
          await button('Ask for a check').click();
          await button('Cancel this check').waitFor();
          await fits();
          await switchCheck(false);
          await go('/check');
          await page
            .getByLabel('What should the maker do next?')
            .fill('Check your business registration with staff.');
          await page
            .getByLabel(
              'I reviewed the saved records and the work still needed.',
            )
            .check();
          await fits();
          await button('Ask for changes').click();
          await page
            .getByText('Super Admin asked for changes', { exact: true })
            .first()
            .waitFor();
          await go('/maker');
          await page
            .getByText('Check your business registration with staff.', {
              exact: true,
            })
            .first()
            .waitFor();
          await page.getByLabel(/I can act for this business\. I ask/).check();
          await button('Send changes for another check').click();
          await button('Cancel this check').waitFor();
          await go('/check');
          await page
            .getByLabel('What should the maker do next?')
            .fill('Bring your business PAN to the reviewer.');
          await page
            .getByLabel(
              'I reviewed the saved records and the work still needed.',
            )
            .check();
          await button('Send report and close check').click();
          await page
            .getByText('Super Admin sent the report', { exact: true })
            .first()
            .waitFor();
          await go('/maker');
          await page
            .getByText('Bring your business PAN to the reviewer.', {
              exact: true,
            })
            .first()
            .waitFor();
          assert.equal(await button('Ask for a check').count(), 0);
          await page.getByText('Check history', { exact: true }).click();
          await fits();
          assert.equal(
            sqlite
              .prepare(
                'SELECT COUNT(*) AS total FROM seller_route_transition_applications',
              )
              .get()?.total,
            0,
          );
          await go('/fees');
          assert.equal(
            (
              await suggest.POST(
                direct(
                  '/api/admin/managed-program/maker/assistance',
                  'reviewer',
                  {
                    action: 'suggest',
                    requestId: crypto.randomUUID(),
                    revision: null,
                    legalName: 'Uninvited helper',
                    registrationAuthority: 'Sample office',
                    taxMode: 'PAN',
                  },
                ),
                context,
              )
            ).status,
            409,
          );
          await page.getByLabel('Staff help fee in NPR').fill('12.50');
          await page
            .getByLabel('Reason for this change')
            .fill('Try a sample assisted draft');
          await fits();
          await page.getByRole('button', { name: 'Review fees' }).click();
          await confirm('Save practice fees');
          await page.getByText('Practice fees saved.').waitFor();
          await go('/maker');
          await page.getByText('Ask a reviewer for help').click();
          await page.getByLabel('Shop reviewer').selectOption('reviewer');
          await page.getByRole('button', { name: 'Allow staff help' }).click();
          await confirm('Allow staff help');
          await page.getByText(/Waiting for a draft/).waitFor();
          await fits();
          await go('/helper');
          await page.getByText(/Help this maker register/).click();
          await page
            .getByLabel('Sample business name')
            .fill('Sample registered firm');
          await page.getByLabel('Registration office').fill('Sample office');
          await fits();
          await page
            .getByRole('button', { name: 'Send draft to maker' })
            .click();
          await page.getByText(/Draft sent/).waitFor();
          await go('/maker');
          await page.getByRole('button', { name: 'Use these details' }).click();
          assert.equal(
            await page.getByLabel('Registered legal name').inputValue(),
            'Sample registered firm',
          );
          await page
            .getByText('Staff help · NPR 12.50', { exact: true })
            .waitFor();
          await page.getByLabel('Registration number').fill('SAMPLE-123');
          await page.getByLabel('PAN or VAT identifier').fill('SAMPLE-PAN');
          await page
            .getByLabel('Receiving-account reference')
            .fill('SIM-REGISTERED-RECEIVING');
          for (const [field, kind] of [
            ['businessRegistration', 'business_registration'],
            ['panCertificate', 'pan_certificate'],
            ['bankVerification', 'bank_verification'],
          ]) {
            await page
              .locator('[name=' + field + 'Id]')
              .selectOption('transition-' + kind);
          }
          const acceptance = page.getByRole('checkbox', {
            name: registeredConsent,
            exact: true,
          });
          assert.equal(await acceptance.isChecked(), false);
          await acceptance.check();
          await page
            .getByRole('button', { name: 'Submit transition for review' })
            .click();
          await page.getByText(/Sample registered firm · submitted/).waitFor();
          assert.equal(
            await page.getByRole('button', { name: /Practise paying/ }).count(),
            0,
          );
          await go('/review');
          await page.getByText(/Practice fee · Staff help/).waitFor();
          await fits();
          const decision = page.locator('select[name="decision"]');
          assert.equal(await decision.inputValue(), '');
          await decision.selectOption('approve');
          await page
            .getByLabel('Review reason', { exact: true })
            .fill('Checked sample authority and business details.');
          await page
            .getByRole('button', { name: 'Record transition decision' })
            .click();
          await page
            .getByText('Simulated staging decision recorded.')
            .waitFor();
          assert.equal(
            await applyDueRouteTransitions(
              db,
              Date.now(),
              f.context.environment,
            ),
            0,
          );
          await go('/maker');
          await page
            .getByRole('button', { name: 'Practise paying NPR 12.50' })
            .click();
          await confirm('Record practice payment');
          await page.getByText(/Practice payment complete/).waitFor();
          await fits();
          assert.equal(
            await applyDueRouteTransitions(
              db,
              Date.now(),
              f.context.environment,
            ),
            1,
          );
          assert.deepEqual(errors, []);
        } catch (error) {
          throw new Error(
            String(error) +
              ' ' +
              JSON.stringify(errors) +
              ' ' +
              (await page.locator('body').innerText()).slice(-450),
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
