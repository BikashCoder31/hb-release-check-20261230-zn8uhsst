import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { ncmRateFixture } from './ncm-rate-fixture';
import { getLiveManagedInvoiceDocument } from '../../lib/db/repositories/live-managed-documents';

export const origin = 'https://public-checkout.test';
export function asActor(userId: string) {
  globalThis.publicCheckoutActor = {
    userId,
    authSubject: userId,
    email: userId + '@local.hastabazaar.test',
  };
}

export async function invoiceFixture(t: TestContext) {
  const f = await ncmRateFixture(t);
  assert.ok(
    f.sqlite
      .prepare('PRAGMA database_list')
      .all()
      .every((row) => row.file === ''),
  );
  f.sqlite.exec(
    "UPDATE seller_profiles SET tax_mode='PAN',tax_registration_number=CASE WHEN id='registered' THEN '123456789' ELSE '987654321' END WHERE id IN ('registered','secondary')",
  );
  const checkout = await import('../../app/api/checkout/route');
  const response = await checkout.POST(f.request(f.body));
  assert.equal(response.status, 201, await response.clone().text());
  const { orderNumber } = (await response.json()) as { orderNumber: string };
  function records() {
    return f.sqlite
      .prepare(
        'SELECT g.* FROM managed_invoice_groups g JOIN orders o ON o.id=g.order_id WHERE o.order_number=? ORDER BY g.invoice_number',
      )
      .all(orderNumber);
  }
  const saved = records();
  assert.equal(saved.length, 2);
  const invoices = await Promise.all(
    saved.map(async (row) => {
      const doc = await getLiveManagedInvoiceDocument(f.db, {
        orderNumber,
        invoiceId: String(row.id),
        receiptTokenHash: null,
        customerId: 'customer',
      });
      assert.ok(doc);
      return doc;
    }),
  );
  const params = { orderNumber, id: invoices[0].id };
  const path = '/orders/' + orderNumber + '/managed-invoices/' + params.id;
  return { db: f.db, sqlite: f.sqlite, records, saved, invoices, params, path };
}
