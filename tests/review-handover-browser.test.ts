import assert from 'node:assert/strict';
import test from 'node:test';
import { origin } from './helpers/cancellation-fulfillment-fixture';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import { reviewHandoverFixture } from './helpers/review-handover-fixture';
import { reviewHandoverDesk } from '../lib/workflows/review-tasks';

void test(
  'Super Admin controls, named handover and next step at 320 and 1366 pixels',
  { timeout: 120000 },
  async () => {
    const api = await import('../app/api/admin/review-tasks/route');
    await verifyControlledForm(
      'Hand work to a teammate',
      `
   import React from 'react';
   import {createRoot} from 'react-dom/client';
   import {ReviewHandover} from './components/admin/review-handover';
   import {ControlCentre} from './components/admin/control-centre';
   const data=window.fixtureData;
   createRoot(document.querySelector('main')).render(data.initial?<ControlCentre {...data}/>:<>
      <h1>{data.title}</h1>
      <p>Current owner · {data.currentOwner}</p>
      {data.form?<ReviewHandover actorId="reviewer" form={data.form}/>:<p>{data.blocked}</p>}
      {data.history.map(item=><p key={item.id}>{item.nextStep}</p>)}
   </>);`,
      async () => {
        const f = await reviewHandoverFixture();
        return {
          db: f.db,
          admin: 'reviewer',
          actor: 'reviewer',
          route: '/api/admin/review-tasks',
          props: () => reviewHandoverDesk(f.db, 'reviewer', f.taskId),
          send: api.POST,
          dispose: () => f.dispose(),
        };
      },
      async ({ page, button, fit, switchMode }) => {
        await switchMode('paused');
        await page.goto(origin + '/task');
        await page.getByText(/New handovers are paused/).waitFor();
        assert.equal(await button('Review handover').count(), 0);
        await switchMode('on');
        await page.goto(origin + '/task');
        await page.getByText('Fictional Maker Studio').waitFor();
        await fit();
        const select = page.getByLabel('Who will take this task?');
        assert.equal(await select.locator('option').count(), 2);
        await select.selectOption({ label: 'Fictional delegate' });
        assert.ok(await button('Review handover').isDisabled());
        await page
          .getByLabel('Why are you handing it over?')
          .fill('My shift is ending.');
        const step = 'Check all submitted papers.';
        await page.getByLabel('What should they do next?').fill(step);
        await button('Review handover').click();
        await page.getByText(/will take this task/).waitFor();
        await fit();
        await button('Edit again').click();
        assert.equal(
          await page.getByLabel('What should they do next?').inputValue(),
          step,
        );
        await button('Review handover').click();
        await button('Confirm handover').click();
        await page.getByText('Current owner · Fictional delegate').waitFor();
        await page.getByText(step, { exact: true }).waitFor();
        await fit();
      },
    );
  },
);
