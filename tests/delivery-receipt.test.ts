import assert from 'node:assert/strict';
import test from 'node:test';
import {
  savedDeliverySaving,
  savedShopFees,
} from '../lib/checkout/delivery-receipt';

void test('discounted receipts use accepted fees and never expose another shop or a courier quote', () => {
  const items = [
    { sellerId: 'a', sellerName: 'A', fulfillmentStatus: 'confirmed' },
    { sellerId: 'b', sellerName: 'B', fulfillmentStatus: 'confirmed' },
  ];
  const shipments = [
    { sellerId: 'a', amountPaisa: 12000, route: 'private' },
    { sellerId: 'b', amountPaisa: 8000, route: 'private' },
  ];
  const charges = [
    { sellerId: 'a', amountPaisa: 9000 },
    { sellerId: 'b', amountPaisa: 6000 },
  ];
  const quote = { storeCount: 2, chargePaisa: 20000, ncm: { shipments } };
  const receipt = JSON.stringify({
    ...quote,
    chargePaisa: 15000,
    subsidy: { amountPaisa: 5000, grossPaisa: 20000, charges },
  });
  assert.equal(savedDeliverySaving(receipt, 15000), 5000);
  assert.equal(savedDeliverySaving(receipt, 9000), undefined);
  assert.deepEqual(savedShopFees(receipt, [items[0]]), [
    { shop: 'A', amountPaisa: 9000 },
  ]);
  assert.deepEqual(savedShopFees(JSON.stringify(quote), [items[0]]), [
    { shop: 'A', amountPaisa: 12000 },
  ]);
  assert.equal(savedShopFees(receipt, items, 20000), undefined);
  const cancelled = [items[0], { ...items[1], fulfillmentStatus: 'cancelled' }];
  assert.deepEqual(savedShopFees(receipt, cancelled, 9000), [
    { shop: 'A', amountPaisa: 9000 },
  ]);
  // Even a matching courier total must not conceal incomplete discount records.
  assert.equal(
    savedShopFees(JSON.stringify({ ...quote, subsidy: {} }), items, 20000),
    undefined,
  );
});
