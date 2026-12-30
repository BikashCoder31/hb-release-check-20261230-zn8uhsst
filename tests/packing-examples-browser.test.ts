import assert from 'node:assert/strict';
import test from 'node:test';
import { readControl } from '../lib/control-centre/access';
import { parcelScope } from '../lib/control-centre/parcel-scope';
import {
  fixture,
  origin,
  target,
} from './helpers/cancellation-fulfillment-fixture';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import { temporaryScreenshots } from './helpers/temporary-screenshots';

void test(
  'Super Admin previews drawings and a seller sees them only while packing on phone and desktop',
  { timeout: 150000 },
  async (t) => {
    const screenshot = await temporaryScreenshots(t);
    await verifyControlledForm(
      'Seller packing checklist',
      `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {ControlCentre} from './components/admin/control-centre';
      import {SellerOrderFulfillmentActions} from './components/seller/order-fulfillment-actions';
      const data=window.fixtureData;
      document.title=data.initial?'Control Centre':'Seller order';
      createRoot(document.querySelector('main')).render(data.initial
        ? <ControlCentre {...data} initialUpdate={13} categories={[{id:'cups',nameEn:'Cups'}]}/>
        : <><h1>Seller order</h1><SellerOrderFulfillmentActions {...data}/></>);
    `,
      async () => {
        const f = await fixture();
        const x = await target(f, 'fulfillment');
        const seller = String(f.rows[0].sellerId);
        return {
          db: f.db,
          actor: x.actorId,
          admin: 'reviewer',
          route: x.path,
          send: (request) => x.api.POST(request, x.context),
          dispose: () => f.dispose(),
          props: async () => {
            const { checklist, setting } = await readControl(
              f.db,
              'packing',
              seller,
            );
            return {
              orderId: f.orderId,
              actorId: x.actorId,
              checklist,
              packingScope: checklist
                ? (await parcelScope(f.db, f.orderId, seller, setting.rule))
                    .scope
                : undefined,
              items: f.sqlite
                .prepare(
                  'SELECT id, quantity, product_name_snapshot AS productName, fulfillment_status AS fulfillmentStatus FROM order_items WHERE order_id=? AND seller_id=?',
                )
                .all(f.orderId, seller),
            };
          },
        };
      },
      async ({ page, fit, button, switchMode }) => {
        const errors: string[] = [];
        page.on('console', (msg) => {
          if (['error', 'warning'].includes(msg.type()))
            errors.push(msg.text());
        });
        const width = page.viewportSize()!.width;
        const figures = page.locator('figure');
        await page.goto(origin + '/admin');
        const manage = button('Manage Seller packing checklist');
        await manage.click();
        assert.equal(await page.title(), 'Control Centre');
        await page.getByLabel('Availability').selectOption('on');
        const steps = page.getByLabel('Packing steps');
        await steps.fill('Tape the box\nFill empty spaces');
        await page
          .getByText('Extra steps by category', { exact: false })
          .click();
        await button('Add an extra step').click();
        await page.getByLabel('Applies to').selectOption('cups');
        await page.getByLabel('What to check').fill('Protect the rim');
        await page.getByLabel('Optional for the seller').check();
        await page
          .getByText('Illustrations for sellers', { exact: false })
          .click();
        const illustration = (name: string) =>
          page.getByRole('combobox', { name });
        await illustration('Tape the box').selectOption('seal');
        await illustration('Fill empty spaces').selectOption('cushion');
        await illustration('Protect the rim').selectOption('wrap');
        await steps.fill('Fill empty spaces\nTape the box');
        assert.equal(await illustration('Tape the box').inputValue(), 'seal');
        assert.equal(await figures.count(), 3);
        await fit();
        await page
          .getByLabel('Reason for change')
          .fill('Show how to wrap a cup');
        await button('Preview change').click();
        await page.getByText('Illustration · Wrap each piece').waitFor();
        await fit();
        await button('Confirm change').click();
        await page
          .getByText('Seller packing checklist saved.', { exact: false })
          .waitFor();
        await manage.click();
        assert.equal(
          await illustration('Protect the rim').inputValue(),
          'wrap',
        );
        await illustration('Tape the box').selectOption('');
        await steps.fill('Fill every gap\nTape the box');
        assert.equal(await figures.count(), 1);
        await page.keyboard.press('Escape');
        await page.goto(origin + '/seller');
        await button('Start preparing').waitFor();
        assert.equal(page.url(), origin + '/seller');
        assert.equal(await page.title(), 'Seller order');
        assert.equal(await figures.count(), 0);
        await button('Start preparing').click();
        await page.getByText('Before you close the package').waitFor();
        assert.equal(await figures.count(), 3);
        assert.match(await figures.first().innerText(), /soft paper/);
        assert.match(await figures.last().innerText(), /rim and handle/);
        assert.equal(
          await page
            .locator('input[type=file], figure img, figure image')
            .count(),
          0,
        );
        await fit();
        await page.screenshot({
          path: screenshot('hb-packing-examples', width),
          fullPage: true,
        });
        const ready = button('Mark ready for pickup');
        assert.ok(await ready.isDisabled());
        await switchMode('off');
        await page.goto(origin + '/seller');
        await ready.waitFor();
        assert.equal(await figures.count(), 0);
        assert.equal(
          await page.getByText('Before you close the package').count(),
          0,
        );
        await switchMode('on');
        await page.goto(origin + '/seller');
        await ready.waitFor();
        assert.equal(await figures.count(), 3);
        assert.ok(await ready.isDisabled());
        await page.getByLabel('Fill empty spaces').check();
        await page.getByLabel('Tape the box').check();
        assert.ok(await ready.isEnabled());
        const submitted = page.waitForResponse((response) =>
          response.url().endsWith('/fulfillment'),
        );
        await ready.click();
        const result = await submitted;
        assert.equal(result.status(), 200);
        const proof = result.request().postDataJSON().checklist;
        assert.equal('packingExamples' in proof, false);
        assert.deepEqual(proof.optional, []);
        await page.waitForLoadState('load');
        await ready.waitFor({ state: 'detached' });
        assert.equal(await figures.count(), 0);
        assert.deepEqual(errors, []);
      },
    );
  },
);
