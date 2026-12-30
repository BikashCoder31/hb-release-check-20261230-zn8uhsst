import test from 'node:test';
import assert from 'node:assert/strict';
import { temporaryScreenshots } from './helpers/temporary-screenshots';
import { publicComparison } from '../lib/catalog/public-comparison';
import { displayWindows } from '../lib/returns/purchase-windows';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import { origin } from './helpers/cancellation-fulfillment-fixture';
import { publishedOfferFixture } from './helpers/public-offer-fixture';

// The Super Admin, seller and buyer share one isolated shop.
void test(
  'one Super Admin can send, approve and pause longer returns on a phone and desktop',
  { timeout: 120000 },
  async (t) => {
    const screenshot = await temporaryScreenshots(t);
    const name = 'Extra time for returns';
    const admin = 'reviewer';
    const password = crypto.randomUUID();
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
        const f = await publishedOfferFixture();
        try {
          const { hostedSessionHash, passwordRecord } =
            await import('../lib/auth/hosted-session');
          f.sqlite.exec(`
        CREATE TABLE IF NOT EXISTS user_credentials(user_id TEXT PRIMARY KEY,password_hash TEXT,password_salt TEXT,password_version INTEGER,created_at INTEGER,updated_at INTEGER);
        CREATE TABLE IF NOT EXISTS user_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT,expires_at INTEGER,created_at INTEGER,last_seen_at INTEGER);
        CREATE TABLE IF NOT EXISTS request_rate_limits(key TEXT PRIMARY KEY,request_count INTEGER,window_started_at INTEGER,expires_at INTEGER);`);
          assert.equal(
            f.sqlite
              .prepare(
                "SELECT COUNT(*) n FROM user_roles WHERE role='super_admin'",
              )
              .get()?.n,
            1,
          );
          const cookie = 'hastabazaar_session=' + crypto.randomUUID();
          const credential = await passwordRecord(password),
            now = Date.now();
          f.sqlite
            .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
            .run(admin, credential.hash, credential.salt, now, now);
          f.sqlite
            .prepare('INSERT INTO user_sessions VALUES(?,?,?,?,?)')
            .run(
              hostedSessionHash(new Headers({ cookie })),
              admin,
              now + 600000,
              now,
              now,
            );
          return {
            db: f.db,
            admin,
            adminProof: { cookie, password },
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
        await page.getByText(/You can approve it yourself/).waitFor();
        await page.getByLabel('Your password').fill(password);
        await button('Send for approval').click();
        await page
          .getByText(name + ' sent for review.', { exact: false })
          .waitFor();
        await compare(7, 15, 48);
        await page.goto(origin + '/admin');
        await button('Approvals').click();
        const decision = page.getByRole('combobox', { name: /^Decision/ });
        assert.equal(await decision.inputValue(), '');
        assert.equal(await button('Approve change').count(), 0);
        await decision.selectOption('approve');
        await page
          .getByLabel('Reason for this decision')
          .fill('Checked payout dates.');
        const confirm = page.getByLabel('Your password');
        assert.equal(await confirm.inputValue(), '');
        await button('Approve change').scrollIntoViewIfNeeded();
        await page.screenshot({
          path: screenshot('hb-return-approval', page.viewportSize()!.width),
        });
        await confirm.fill('Wrong test password');
        await button('Approve change').click();
        await page
          .getByRole('alert')
          .filter({ hasText: /password is incorrect/ })
          .waitFor();
        assert.equal(await confirm.inputValue(), '');
        assert.equal(await decision.inputValue(), 'approve');
        await confirm.fill(password);
        await fit();
        await button('Approve change').click();
        await page
          .getByText(name + ' approved and saved.', { exact: false })
          .waitFor();
        await button('History').click();
        await page.getByText(/^Requested by Fictional reviewer/).waitFor();
        await page.getByText(/^Approved by Fictional reviewer/).waitFor();
        await page.getByText(/Checked payout dates/).waitFor();
        await fit();
        await compare(12, 22, 72);
        await switchMode('paused');
        await compare(7, 15, 48);
      },
    );
  },
);
