import { commerceOrderFixture } from './commerce-order-fixture';
import { createCodOrder } from '../../lib/db/repositories/orders';
import {
  confirmFirstCodReview,
  getFirstCodReview,
} from '../../lib/orders/first-cod-review';
import { prepareSellerParcels } from '../../lib/operations/parcels';

export async function packingBatchFixture() {
  const f = await commerceOrderFixture(true);
  try {
    f.sqlite
      .exec(`INSERT INTO carts(id,anonymous_token_hash,currency,created_at,updated_at)
      VALUES ('second-cart','second-token','NPR',1,1);
      INSERT INTO cart_items(id,cart_id,product_id,quantity,created_at,updated_at)
      VALUES ('second-line','second-cart','product-a',2,1,1);`);
    const next = await createCodOrder(
      f.database,
      'second-token',
      'second-receipt',
      {
        customerAuthSubject: 'checkout-buyer',
        customerEmail: 'buyer@example.test',
        customerPhone: '9811111111',
        locale: 'en-NP',
        termsAccepted: true,
        idempotencyKey: 'second-shop-print-order',
        address: {
          recipientName: 'Fictional Buyer',
          phone: '9811111111',
          province: 'Bagmati',
          district: 'Kathmandu',
          municipality: 'Kathmandu',
          locality: 'Ward 1',
        },
      },
      200,
      'checkout-buyer',
    );
    const orderId = String(
      f.sqlite
        .prepare('SELECT id FROM orders WHERE order_number=?')
        .get(next.orderNumber)!.id,
    );
    if (await getFirstCodReview(f.database, orderId))
      await confirmFirstCodReview(f.database, {
        orderId,
        actorId: 'owner',
        reason: 'Confirmed fictional second order',
        requestId: 'second-cod',
        now: 201,
      });
    await prepareSellerParcels(f.database, {
      orderId,
      actorId: 'owner',
      requestId: 'second-prepare',
      now: 202,
    });
    return {
      ...f,
      secondId: orderId,
      choices: [
        {
          id: f.orderId,
          orderNumber: f.placed.orderNumber,
          name: 'Craft A',
          count: 1,
        },
        {
          id: orderId,
          orderNumber: next.orderNumber,
          name: 'Craft A',
          count: 1,
        },
      ],
    };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}
