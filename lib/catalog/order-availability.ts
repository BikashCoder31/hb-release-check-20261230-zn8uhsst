// A pause changes what shoppers can order, never the saved stock or price.
export function orderPauseLabel(shopPaused?: boolean, newOrdersPaused?: boolean) {
  return shopPaused ? 'Shop on a break' : newOrdersPaused ? 'New orders paused' : null;
}

export function listingOrderBlock(
  product: { shopPaused?: boolean; purchasable?: boolean; inventoryQuantity: number },
  ordersOpen: boolean,
) {
  return orderPauseLabel(product.shopPaused, !ordersOpen) ??
    (product.purchasable && product.inventoryQuantity > 0 ? null : 'Currently unavailable to order');
}
