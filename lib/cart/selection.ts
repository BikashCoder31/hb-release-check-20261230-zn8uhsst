import { cartLimitIssue } from './control-options';
import { normalizeDistrict } from '../checkout/nepal-address';
import { listCustomerAddresses } from '../db/repositories/customers';
import { resolveSplitAddress } from './split-checkout';
import { showControl } from '../control-centre/access';
import { getCart, type CartView } from '../db/repositories/cart';
import { cartSelection, parseCartSelection, parseSplit, selectedCartTotals } from './checkout-scope';
import { isBuyNowCartHash } from './storage';

export type CheckoutCart = CartView & { selection?: string; split?: string; selectionError?: string };

// Resolve every preview, discount and payment option against the same lines.
// A missing line closes the entire selection. An empty view still lets a saved
// exact request recover a committed receipt after those lines have been sold.
export async function getCheckoutCart(
  db: D1Database, tokenHash: string, buyerId?: string | null, selection?: string, split?: string,
  delivery?: { district: string; municipality?: string; locality?: string },
): Promise<CheckoutCart> {
  const closed = (selectionError: string): CheckoutCart => ({
    items: [], itemSubtotalPaisa: 0, itemCount: 0, hasUnavailableItems: false, selection, split, selectionError,
  });
  if (parseSplit(split, selection) === null) return closed('Go back to your cart and choose the addresses again.');
  // Split checkout already depends on New orders. Apply that same pause to
  // ordinary and Buy now previews before requesting rates or offering payment.
  // The regular cart still uses getCart, including while sales are paused.
  if (!split && !await showControl(db, 'orders'))
    return closed('New orders are paused. Your cart is saved. Try again later.');
  if (selection === undefined) {
    const cart = await getCart(db, tokenHash, buyerId);
    const issue = cartLimitIssue(cart.items, cart.limits);
    return issue ? closed(issue) : cart;
  }
  if (isBuyNowCartHash(tokenHash) || parseCartSelection(selection) !== selection)
    return closed('Return to your cart and choose your items again.');
  if (split) {
    if (!buyerId || !await showControl(db, 'splitCheckout'))
      return closed('Separate orders are paused. Your other items stay in your cart.');
    const address = await resolveSplitAddress(buyerId, await listCustomerAddresses(db, buyerId), selection, split);
    if (!address || (delivery && (
      (normalizeDistrict(address.district) ?? address.district) !== delivery.district ||
      (delivery.municipality !== undefined && address.municipality !== delivery.municipality.trim()) ||
      (delivery.locality !== undefined && address.locality !== delivery.locality.trim())
    ))) return closed('This saved address changed. Go back to your cart and choose the addresses again.');
  } else if (!await showControl(db, 'cartSelection'))
    return closed('Choosing part of your cart is paused. Go back to review your whole cart.');
  const cart = await getCart(db, tokenHash, buyerId);
  const ids = new Set(selection.split(','));
  const items = cart.items.filter(item => ids.has(item.id));
  if (cartSelection(items) !== selection)
    return closed('Your choices changed. Check your orders before choosing items again.');
  const issue = cartLimitIssue(items, cart.limits);
  return issue ? closed(issue) : { selection, split, items, limits: cart.limits, ...selectedCartTotals(items) };
}
