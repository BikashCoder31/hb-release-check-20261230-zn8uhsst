// A multi-shop order remains dispatched until its final parcel arrives.
// The individual order item must already be delivered in every case.
const orderStates = ['dispatched', 'delivered'];
export const mayHaveDeliveredItems = (status: string) =>
  orderStates.includes(status);

export function deliveredReviewSql(
  order: 'orders' | 'o',
  item: 'order_items' | 'i',
) {
  return `${order}.status IN ('${orderStates.join("','")}') AND ${item}.fulfillment_status='delivered'`;
}

// Verify the purchase independently of moderation. A valid delivery remains
// evidence after a later return, even when the order is no longer open.
export function verifiedReviewSql(review: 'r' | 'product_reviews') {
  return `EXISTS (SELECT 1 FROM order_items verified_item
    JOIN orders verified_order ON verified_order.id=verified_item.order_id
    WHERE verified_item.id=${review}.order_item_id
      AND verified_item.product_id=${review}.product_id
      AND HEX(verified_order.customer_id)=HEX(${review}.customer_id)
      AND verified_item.fulfillment_status='delivered')`;
}
