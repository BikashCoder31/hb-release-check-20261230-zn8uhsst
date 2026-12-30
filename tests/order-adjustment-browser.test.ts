import assert from 'node:assert/strict';
import test from 'node:test';
import { origin } from './helpers/cancellation-fulfillment-fixture';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { manualOrderFixture } from './helpers/manual-payment-fixture';
import { saveControl } from '../lib/control-centre/management';
import { readOrderAdjustment } from '../lib/orders/order-adjustment';

for (const mixed of [false, true])
  void test(
    'Control Centre to buyer, seller and final receipt on a phone and desktop · ' +
      (mixed ? 'two shops' : 'one shop'),
    { timeout: 120000 },
    async () => {
      const route =
        await import('../app/orders/[orderNumber]/adjustment/route');
      let audience: 'customer' | 'seller' | 'staff' = 'customer';
      let proof = '';
      await verifyControlledForm(
        'Change quantity or payment before packing',
        `
 import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {OrderAdjustment} from './components/commerce/order-adjustment';
 import {ControlCentre} from './components/admin/control-centre';
 const data=window.fixtureData;
 createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:<>
 <h1>Order {data.orderNumber}</h1>
 {data.view ? <OrderAdjustment {...data}/>:<p>Order history</p>}
 </>);
 `,
        async () => {
          audience = 'customer';
          const f = await commerceOrderFixture(mixed),
            orderNumber = f.placed.orderNumber;
          f.sqlite
            .exec(`CREATE TABLE IF NOT EXISTS user_credentials(user_id TEXT PRIMARY KEY REFERENCES users(id),password_hash TEXT NOT NULL,password_salt TEXT NOT NULL,password_version INTEGER NOT NULL DEFAULT 1,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS user_sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires_at INTEGER NOT NULL,created_at INTEGER NOT NULL,last_seen_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS account_email_verifications(user_id TEXT PRIMARY KEY,email TEXT,verified_at INTEGER);
        CREATE TABLE IF NOT EXISTS request_rate_limits(key TEXT PRIMARY KEY,request_count INTEGER,window_started_at INTEGER,expires_at INTEGER);`);
          const { hostedSessionHash, passwordRecord } =
            await import('../lib/auth/hosted-session');
          const cookie = 'hastabazaar_session=' + crypto.randomUUID(),
            password = crypto.randomUUID(),
            credential = await passwordRecord(password),
            now = Date.now();
          f.sqlite
            .prepare('INSERT INTO user_credentials VALUES(?,?,?,1,?,?)')
            .run('owner', credential.hash, credential.salt, now, now);
          f.sqlite
            .prepare('INSERT INTO user_sessions VALUES(?,?,?,?,?)')
            .run(
              hostedSessionHash(new Headers({ cookie })),
              'owner',
              now + 600000,
              now,
              now,
            );
          proof = password;
          const id = () =>
            audience === 'staff'
              ? 'owner'
              : audience === 'seller'
                ? 'user-a'
                : 'checkout-buyer';
          return {
            db: f.database,
            admin: 'owner',
            adminProof: { cookie, password },
            get actor() {
              return id();
            },
            route: '/orders/' + orderNumber + '/adjustment',
            props: async () => ({
              actorId: id(),
              orderNumber,
              audience,
              view: await readOrderAdjustment(
                f.database,
                orderNumber,
                audience !== 'customer'
                  ? { role: audience, id: id(), authSubject: id() }
                  : {
                      role: 'customer',
                      customer: { id: id(), authSubject: id() },
                      receiptTokenHash: null,
                    },
              ),
            }),
            send: (request) =>
              route.POST(request, { params: Promise.resolve({ orderNumber }) }),
            dispose: () => f.dispose(),
          };
        },
        async ({ page, button, fit, switchMode }) => {
          await page.goto(origin + '/buyer');
          await page.getByText('Order history').waitFor();
          await page.goto(origin + '/admin');
          await button('Manage Cart limits').click();
          await page.getByLabel('How many of each').fill('2');
          await page
            .getByLabel('Reason for change')
            .fill('Limit each item to two on new orders.');
          await button('Preview change').click();
          await button('Confirm change').click();
          await page
            .getByText('Cart limits saved.', { exact: false })
            .waitFor();
          await button(
            'Manage Change quantity or payment before packing',
          ).click();
          await page.getByLabel('Availability').selectOption('selected');
          await page.getByRole('checkbox', { name: /Shop a/ }).check();
          const include = page.getByLabel(
            'Include cash orders from several shops',
          );
          assert.equal(await include.isChecked(), false);
          if (mixed) await include.check();
          await page.getByLabel('Hours to reply').fill('3');
          await page
            .getByLabel('Reason for change')
            .fill('Give this shop and its buyers three hours.');
          await fit();
          await button('Preview change').click();
          await page.getByLabel('Your password').fill(proof);
          await button('Confirm change').click();
          await page
            .getByText('Change quantity or payment before packing saved.', {
              exact: false,
            })
            .waitFor();
          await page.goto(origin + '/buyer');
          await page
            .getByText(
              mixed
                ? 'Change this parcel’s quantity'
                : 'Change quantity or payment',
            )
            .click();
          assert.ok(await button('Check new total').isDisabled());
          await page.getByText('You can order up to 2 of this item.').waitFor();
          assert.deepEqual(
            await page
              .getByLabel('New quantity')
              .locator('option')
              .allTextContents(),
            ['1', '2'],
          );
          await fit();
          await page.getByLabel('New quantity').selectOption('2');
          await button('Check new total').click();
          await page
            .getByText(/Asking pauses packing for up to 3 hours/)
            .waitFor();
          await button('Ask the shop').waitFor();
          if (mixed) {
            await page.getByText(/Pay .*480.*for this new parcel/).waitFor();
            await page.getByText(/Pay .*235.*for the other parcels/).waitFor();
            assert.equal(
              await page.getByRole('combobox', { name: 'Payment' }).count(),
              0,
            );
          }
          await fit();
          await button('Ask the shop').click();
          await page.getByText('Waiting for the shop').waitFor();
          audience = 'staff';
          await page.goto(origin + '/staff');
          await page.getByText('Order change history').click();
          await page.getByText('Buyer asked for a change').waitFor();
          assert.equal(await button('Agree to the change').count(), 0);
          await fit();
          await switchMode('paused');
          audience = 'customer';
          await page.goto(origin + '/buyer');
          await page
            .getByText(/New orders or quantity changes are paused/)
            .waitFor();
          await button('Keep original order').click();
          await page.getByText(/You withdrew the request/).waitFor();
          await switchMode('selected');
          await page.goto(origin + '/buyer');
          await page
            .getByText(
              mixed
                ? 'Change this parcel’s quantity'
                : 'Change quantity or payment',
            )
            .click();
          await page.getByLabel('New quantity').selectOption('2');
          await button('Check new total').click();
          await button('Ask the shop').click();
          await page.getByText('Waiting for the shop').waitFor();
          audience = 'seller';
          await page.goto(origin + '/seller');
          await button('Agree to the change').waitFor();
          await fit();
          await button('Agree to the change').click();
          await page.getByText('Waiting for the customer').waitFor();
          audience = 'customer';
          await page.goto(origin + '/buyer');
          const confirm = button(
            mixed ? 'Cancel and replace parcel' : 'Cancel and replace order',
          );
          await confirm.waitFor();
          assert.ok(await confirm.isDisabled());
          await page.getByRole('checkbox', { name: /I agree/ }).check();
          await fit();
          if (mixed && page.viewportSize()!.width > 1000) {
            await page.evaluate(() => {
              document.documentElement.style.zoom = '2';
            });
            await fit();
            await page.evaluate(() => {
              document.documentElement.style.zoom = '';
            });
          }
          await confirm.click();
          await page.getByRole('link', { name: /Open new order/ }).waitFor();
          await fit();
          await switchMode('paused');
          await page.goto(origin + '/buyer');
          await page.getByRole('link', { name: /Open new order/ }).waitFor();
          audience = 'staff';
          await page.goto(origin + '/staff');
          await page.getByText('Order change history').click();
          await page.getByText('Buyer withdrew the request').waitFor();
          await page.getByText('Shop agreed').waitFor();
          const receipt = page.getByRole('link', { name: /View replacement/ });
          assert.match(
            (await receipt.getAttribute('href'))!,
            /^\/admin\/orders\//,
          );
          assert.equal(await button('Cancel and replace order').count(), 0);
          await fit();
        },
      );
    },
  );

void test(
  'the buyer can change only the payment method, check the shop approval and reach the unpaid bank order on both screen sizes',
  { timeout: 120000 },
  async () => {
    const route = await import('../app/orders/[orderNumber]/adjustment/route');
    let seller = false;
    let checkPayment = () => {};
    await verifyControlledForm(
      'Change quantity or payment before packing',
      `
 import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {OrderAdjustment} from './components/commerce/order-adjustment';
 const data=window.fixtureData;
 createRoot(document.querySelector('main')).render(<OrderAdjustment {...data}/>);
 `,
      async () => {
        seller = false;
        const f = await manualOrderFixture({ method: 'cod' });
        try {
          const orderNumber = f.order.orderNumber;
          await saveControl(f.db, 'reviewer', {
            key: 'cartLimits',
            revision: null,
            currentStart: null,
            starts: null,
            reason: 'Allow only one of each item on new orders.',
            rule: {
              mode: 'on',
              shops: [],
              checks: [],
              cartLines: 20,
              itemQuantity: 1,
            },
          });
          await saveControl(f.db, 'reviewer', {
            key: 'orderAdjustments',
            revision: null,
            currentStart: null,
            starts: null,
            reason: 'Verify a payment-only change in this isolated test.',
            rule: {
              mode: 'selected',
              shops: ['registered'],
              checks: [],
              responseHours: 1,
            },
          });
          f.sqlite.exec(
            'CREATE TABLE IF NOT EXISTS request_rate_limits(key TEXT PRIMARY KEY,request_count INTEGER,window_started_at INTEGER,expires_at INTEGER)',
          );
          const actor = () => (seller ? 'registered-owner' : 'customer');
          checkPayment = () => {
            const rows = f.sqlite
              .prepare(
                'SELECT o.status,o.payment_status,p.amount_paisa,p.provider FROM orders o JOIN payments p ON p.order_id=o.id ORDER BY p.provider',
              )
              .all();
            assert.equal(rows.length, 2);
            assert.equal(rows[0].provider, 'manual_bank');
            assert.equal(rows[0].status, 'placed');
            assert.equal(rows[0].payment_status, 'unpaid');
            assert.ok(Number(rows[0].amount_paisa) > 0);
            assert.equal(rows[1].provider, 'manual_cod');
            assert.equal(rows[1].status, 'cancelled');
            assert.equal(rows[1].amount_paisa, 0);
          };
          return {
            db: f.db,
            admin: 'reviewer',
            get actor() {
              return actor();
            },
            route: '/orders/' + orderNumber + '/adjustment',
            props: async () => ({
              actorId: actor(),
              orderNumber,
              audience: seller ? 'seller' : 'customer',
              view: await readOrderAdjustment(
                f.db,
                orderNumber,
                seller
                  ? { role: 'seller', id: actor(), authSubject: actor() }
                  : {
                      role: 'customer',
                      customer: { id: actor(), authSubject: actor() },
                      receiptTokenHash: null,
                    },
              ),
            }),
            send: (request) =>
              route.POST(request, { params: Promise.resolve({ orderNumber }) }),
            dispose: () => f.dispose(),
          };
        } catch (error) {
          f.dispose();
          throw error;
        }
      },
      async ({ page, button, fit }) => {
        await page.goto(origin + '/buyer');
        await page.getByText('Change quantity or payment').click();
        assert.ok(await page.getByLabel('New quantity').isDisabled());
        await page
          .getByText('Choose bank transfer to see the new total.')
          .waitFor();
        await page
          .getByRole('combobox', { name: /Payment/ })
          .selectOption('manual_bank');
        await button('Check new total').click();
        await page
          .getByText(/Asking pauses packing for up to 1 hour\./)
          .waitFor();
        await page.getByText(/Wait for the new order before paying/).waitFor();
        await fit();
        await button('Ask the shop').click();
        await page.getByText('Waiting for the shop').waitFor();
        seller = true;
        await page.goto(origin + '/seller');
        await page
          .getByText(/Wait for payment approval before packing/)
          .waitFor();
        await fit();
        await button('Agree to the change').click();
        await page.getByText('Waiting for the customer').waitFor();
        seller = false;
        await page.goto(origin + '/buyer');
        await page.getByRole('checkbox', { name: /I agree/ }).check();
        await fit();
        await button('Cancel and replace order').click();
        await page.getByRole('link', { name: /Open new order/ }).waitFor();
        await fit();
        checkPayment();
      },
    );
  },
);
