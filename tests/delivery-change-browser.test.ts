import assert from 'node:assert/strict';
import test from 'node:test';
import { origin } from './helpers/cancellation-fulfillment-fixture';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import { commerceOrderFixture } from './helpers/commerce-order-fixture';
import { readDeliveryChange } from '../lib/orders/delivery-change';

void test(
  'Super Admin controls and buyer confirmation on a phone and desktop',
  { timeout: 120000 },
  async () => {
    const customer = await import('../app/orders/[orderNumber]/delivery/route');
    await verifyControlledForm(
      'Correct delivery details',
      `
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {DeliveryChange} from './components/commerce/delivery-change';
      import {ControlCentre} from './components/admin/control-centre';
      const data=window.fixtureData;
      createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:<>
        <h1>Order {data.orderNumber}</h1>
        {data.view ? <div className="min-w-0 rounded-xl border p-4">
          <p>{data.view.current.locality}</p>
          <DeliveryChange {...data}/>
        </div>:<p>Order history</p>}
      </>);
    `,

      async () => {
        const f = await commerceOrderFixture();
        const actorId = 'checkout-buyer',
          orderNumber = f.placed.orderNumber;
        return {
          db: f.database,
          admin: 'owner',
          actor: actorId,
          route: '/orders/' + orderNumber + '/delivery',
          props: async () => ({
            actorId,
            orderNumber,
            view: await readDeliveryChange(f.database, orderNumber, {
              userId: actorId,
              authSubject: actorId,
            }),
          }),
          send: (request) =>
            customer.POST(request, {
              params: Promise.resolve({ orderNumber }),
            }),
          dispose: () => f.dispose(),
        };
      },
      async ({ page, button, fit, switchMode }) => {
        const feature = 'Correct delivery details';
        await switchMode('paused');
        await page.goto(origin + '/buyer');
        await page.getByText('Order history').waitFor();
        assert.equal(await page.getByText(feature).count(), 0);
        await switchMode('selected');
        await page.goto(origin + '/buyer');
        await page.getByText(feature).click();
        assert.ok(await button('Review changes').isDisabled());
        await page.getByLabel('Ward', { exact: true }).fill('03');
        await page.getByLabel('Street or area').fill('Fictional gate 9');
        await fit();
        await button('Review changes').click();
        await page.getByText(/Ward 3, Fictional gate 9/).waitFor();
        await page.getByText('Cash due after the change').waitFor();
        await fit();
        await button('Edit again').click();
        assert.equal(
          await page.getByLabel('Street or area').inputValue(),
          'Fictional gate 9',
        );
        await page.getByLabel('Street or area').fill('Fictional gate 10');
        await button('Review changes').click();
        await button('Confirm delivery details').click();
        await page.getByText('Fictional gate 10', { exact: true }).waitFor();
        await fit();
      },
    );
  },
);
