import test from 'node:test';
import { publicComparison } from '../lib/catalog/public-comparison';
import { displayWindows } from '../lib/returns/purchase-windows';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import { origin } from './helpers/cancellation-fulfillment-fixture';
import { publishedOfferFixture } from './helpers/public-offer-fixture';

// Both Super Admin decisions and the buyer's comparison use the same isolated shop.
void test(
  'longer returns need both approvals before buyers see them on a phone and desktop',
  { timeout: 120000 },
  async () => {
    const name = 'Extra time for returns';
    let admin = 'reviewer';
    const proofs = new Map<string, { cookie: string; password: string }>();
    await verifyControlledForm(
      name,
      `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {ControlCentre} from './components/admin/control-centre';
    import {ComparisonTable} from './components/catalog/comparison-table';
    import {GuidedStorefrontPreview} from './components/seller/guided-storefront-preview';
    const data=window.fixtureData;
    createRoot(document.querySelector('main')).render(
      data.initial ? <ControlCentre {...data}/> : location.pathname === '/seller'
        ? <GuidedStorefrontPreview {...data.seller}/> : <ComparisonTable {...data.comparison}/>);
  `,
      async () => {
        admin = 'reviewer';
        const f = await publishedOfferFixture();
        try {
          const { hostedSessionHash, passwordRecord } =
            await import('../lib/auth/hosted-session');
          f.sqlite.exec(`
        INSERT INTO users(id,auth_subject,email,display_name,status,created_at,updated_at)
          VALUES('checker','checker','checker@local.hastabazaar.test','Second checker','active',1,1);
        INSERT INTO user_roles(user_id,role,assigned_at) VALUES('checker','super_admin',1);
        CREATE TABLE IF NOT EXISTS user_credentials(user_id TEXT PRIMARY KEY,password_hash TEXT,password_salt TEXT,password_version INTEGER,created_at INTEGER,updated_at INTEGER);
        CREATE TABLE IF NOT EXISTS user_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at INTEGER,created_at INTEGER,last_seen_at INTEGER);
        CREATE TABLE IF NOT EXISTS request_rate_limits(key TEXT PRIMARY KEY,request_count INTEGER,window_started_at INTEGER,expires_at INTEGER);`);
          for (const id of ['reviewer', 'checker']) {
            const cookie = 'hastabazaar_session=' + crypto.randomUUID();
            const password = crypto.randomUUID(),
              credential = await passwordRecord(password),
              now = Date.now();
            f.sqlite
              .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
              .run(id, credential.hash, credential.salt, now, now);
            f.sqlite
              .prepare('INSERT INTO user_sessions VALUES(?,?,?,?,?)')
              .run(
                hostedSessionHash(new Headers({ cookie })),
                id,
                now + 600000,
                now,
                now,
              );
            proofs.set(id, { cookie, password });
          }
          return {
            db: f.db,
            get admin() {
              return admin;
            },
            get adminProof() {
              return proofs.get(admin)!;
            },
            actor: 'customer',
            route: '/unused',
            send: async () => {
              throw Error('Comparison must only read.');
            },
            props: async () => ({
              comparison: await publicComparison(f.db, f.slug),
              seller: {
                returnWindows: await displayWindows(f.db),
                draft: {
                  ...f.input,
                  answers: { ...f.input.answers, returnEligible: 'yes' },
                },
                settings: {
                  id: f.productId,
                  sellerId: 'registered',
                  tradingName: 'Test shop',
                  categoryName: 'Cups',
                  launchPricing: false,
                  uploads: [],
                },
                deliveryRates: null,
                occasionNames: [],
              },
            }),
            dispose: () => f.dispose(),
          };
        } catch (error) {
          f.dispose();
          throw error;
        }
      },
      async ({ page, button, fit, switchMode }) => {
        const compare = async (days: number, sealed: number, hours: number) => {
          await page.goto(origin + '/shop/compare');
          await page
            .getByText(
              new RegExp(
                'request within ' + days + ' days.*within ' + sealed + ' days',
              ),
            )
            .waitFor();
          await page.getByText('Conditions', { exact: true }).click();
          await page
            .getByText('Report visible damage within ' + hours + ' hours', {
              exact: false,
            })
            .waitFor();
          await fit();
          await page.goto(origin + '/seller');
          await page
            .getByRole('heading', { name: days + ' days to ask for a return' })
            .waitFor();
          await page
            .getByText(
              new RegExp(
                'request within ' + days + ' days.*within ' + sealed + ' days',
              ),
            )
            .waitFor();
          await page
            .getByText('Report visible damage within ' + hours + ' hours', {
              exact: false,
            })
            .waitFor();
          await fit();
        };
        await page.goto(origin + '/admin');
        await button('Manage ' + name).click();
        await page.getByLabel('Availability').selectOption('on');
        await page.getByLabel('Days to ask for a return').fill('12');
        await page.getByLabel('Days if the original seal is intact').fill('22');
        await page.getByLabel('Hours to report visible damage').fill('72');
        await page
          .getByLabel('Reason for change')
          .fill('Give buyers extra time during the holidays.');
        await button('Preview change').click();
        await fit();
        await page
          .getByLabel('Your password')
          .fill(proofs.get(admin)!.password);
        await button('Send for approval').click();
        await page
          .getByText(name + ' sent for review.', { exact: false })
          .waitFor();
        await compare(7, 15, 48);
        admin = 'checker';
        await page.goto(origin + '/admin');
        await button('Approvals').click();
        await page
          .getByRole('combobox', { name: /^Decision/ })
          .selectOption('approve');
        await page
          .getByLabel('Reason for this decision')
          .fill('Check the new times and the payout risk.');
        await page
          .getByLabel('Your password')
          .fill(proofs.get(admin)!.password);
        await fit();
        await button('Approve change').click();
        await page
          .getByText(name + ' approved and saved.', { exact: false })
          .waitFor();
        await compare(12, 22, 72);
        await switchMode('paused');
        await compare(7, 15, 48);
      },
    );
  },
);
