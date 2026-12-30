import { readControl } from '../control-centre/access';
import { cartDefaults } from './control-options';
import { CartConflictError } from './storage';

export async function readCartLimits(db: D1Database, now?: number) {
  const control = await readControl(db, 'cartLimits', undefined, now);
  const limits = control.enabled
    ? {
        cartLines: control.setting.rule.cartLines!,
        itemQuantity: control.setting.rule.itemQuantity!,
      }
    : cartDefaults.cartLimits;
  return { limits, guards: control.guards };
}

export function checkCartQuantity(limit: number, quantity: number) {
  if (quantity > limit)
    throw new CartConflictError(
      `Choose up to ${limit} of each item. Check how many are in your cart.`,
    );
}

export async function checkNewLine(
  db: D1Database,
  cartId: string,
  limit: number,
) {
  const count = await db
    .prepare(`SELECT (SELECT COUNT(*) FROM cart_items WHERE cart_id=?) +
    (SELECT COUNT(*) FROM cart_offer_lines WHERE cart_id=?) AS lines`)
    .bind(cartId, cartId)
    .first<{ lines: number }>();
  if (!count || count.lines >= limit)
    throw new CartConflictError(
      `Your cart can hold ${limit} different ${limit === 1 ? 'item' : 'items'}. Buy or remove an item to make room.`,
    );
}
