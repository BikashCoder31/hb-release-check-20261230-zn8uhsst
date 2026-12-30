import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listAdminOrderParcels,
  parcelCashRecords,
} from '../lib/operations/parcels';
import { verifyControlledForm } from './helpers/controlled-form-browser';
import {
  origin,
  post,
  state,
} from './helpers/cancellation-fulfillment-fixture';
import { incomingParcelFixture } from './helpers/incoming-parcel-fixture';

void test('one Super Admin can reject their rider claim on phone and desktop without recording cash', async () => {
  const { POST } = await import('../app/api/admin/orders/[id]/parcels/route');
  const actor = 'reviewer';
  await verifyControlledForm(
    'Parcels and cash on delivery',
    `import React from 'react';
     import {createRoot} from 'react-dom/client';
     import {ParcelControls} from './components/admin/parcel-controls';
     createRoot(document.querySelector('main')).render(<ParcelControls {...window.fixtureData}/>);`,
    async () => {
      const f = await incomingParcelFixture();
      const { db, orderId, sqlite, jobId, claimId } = f;
      const route = '/api/admin/orders/' + orderId + '/parcels';
      const send = (request: Request) =>
        POST(request, { params: Promise.resolve({ id: orderId }) });
      sqlite
        .prepare(
          "INSERT INTO user_roles(user_id,role,assigned_at) VALUES (?,'rider',1)",
        )
        .run(actor);
      sqlite
        .prepare(
          "UPDATE shipping_parcels SET method='own_rider',rider_user_id=? WHERE shipping_job_id=?",
        )
        .run(actor, jobId);
      sqlite
        .prepare('UPDATE parcel_cash_records SET rider_user_id=? WHERE id=?')
        .run(actor, claimId);
      return {
        admin: actor,
        actor,
        db,
        route,
        props: async () => ({
          actorId: actor,
          orderId,
          canPrepare: false,
          isSuperAdmin: true,
          canReviewIncoming: true,
          compensation: [],
          records: await parcelCashRecords(db, orderId),
          parcels: await listAdminOrderParcels(db, orderId),
        }),
        send: async (request) => {
          const body = await request.clone().json();
          assert.equal(state.actor, actor);
          assert.equal((await send(post(route, body, 'delegate'))).status, 403);
          const missing = post(route, body, actor);
          missing.headers.delete('x-hastabazaar-actor');
          assert.equal((await send(missing)).status, 403);
          const result = await send(request);
          assert.equal(result.status, 200, await result.clone().text());
          assert.equal((await send(post(route, body, actor))).status, 200);
          const balance = sqlite
            .prepare(
              'SELECT actual_cash_paisa,remaining_paisa FROM cod_reconciliation_balances WHERE shipping_job_id=?',
            )
            .get(jobId)!;
          assert.equal(balance.actual_cash_paisa, 0);
          assert.equal(balance.remaining_paisa, f.order.grandTotalPaisa);
          assert.equal(
            sqlite
              .prepare(
                "SELECT COUNT(*) n FROM audit_logs WHERE action='parcel.reject_remittance' AND actor_id=?",
              )
              .get(actor)!.n,
            1,
          );
          return result;
        },
        dispose: f.dispose,
      };
    },
    async ({ page, button, fit }) => {
      await page.goto(origin + '/order');
      const dialog = page.getByRole('dialog');
      await button('Reject claim').click();
      await dialog.getByText(/The amount still due stays the same/).waitFor();
      await fit();
      await button('Go back').click();
      await page.getByText(/FICTIONAL-FOCUSED-REMITTANCE · pending/).waitFor();
      await button('Reject claim').click();
      await dialog.getByRole('button', { name: 'Reject claim' }).click();
      await page.getByText(/FICTIONAL-FOCUSED-REMITTANCE · rejected/).waitFor();
      assert.equal(await button('Reject claim').count(), 0);
      await fit();
    },
  );
});
