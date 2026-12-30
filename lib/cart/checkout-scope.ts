import { hashOpaqueToken } from '@/lib/cart/session';
import { MAX_CART_LINES } from './storage';
import { bagNeedsReview } from '../checkout/parcel-display';

// The reference travels through sign-in. It never grants access without the
// original HttpOnly cart cookie, and another tab can have its own selection.
export function isBuyNowReference(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

// Only opaque line IDs travel through sign-in. The original cart cookie is
// still required. An empty, repeated or mixed selection must never mean "all".
export function cartSelection(lines: readonly { id: string }[]) {
  return lines.map(line => line.id).sort().join(',');
}

export function selectedCartTotals(items: readonly Parameters<typeof bagNeedsReview>[0][]) {
  return {
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    itemSubtotalPaisa: items.reduce((sum, item) => sum + (item.pricePaisa ?? 0) * item.quantity, 0),
    hasUnavailableItems: items.some(bagNeedsReview),
  };
}

export function parseCartSelection(value: unknown, buyNow?: unknown) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || buyNow !== undefined || value.length > MAX_CART_LINES * 65) return null;
  const ids = value.split(',');
  if (ids.length > MAX_CART_LINES || new Set(ids).size !== ids.length ||
      ids.some(id => !/^[a-zA-Z0-9_-]{1,64}$/.test(id))) return null;
  return ids.sort().join(',');
}

export const SPLIT_CHECKOUT_HEADER = 'x-hb-checkout-split';

export function parseSplit(value: unknown, selection: string | undefined | null) {
  if (value === undefined) return undefined;
  return selection && typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

export function checkoutPath(path: string, buyNow?: string, selection?: string, split?: string) {
  if (selection !== undefined) return path + '?items=' + encodeURIComponent(selection) + (split ? '&split=' + split : '');
  return buyNow === undefined ? path : path + '?buyNow=' + encodeURIComponent(buyNow);
}

export async function buyNowCartHash(cartHash: string, reference: string) {
  // Ordinary cart hashes are hex. No ordinary cookie value can address this cart.
  return 'buy-' + await hashOpaqueToken(cartHash + ':' + reference);
}

export async function checkoutCartHash(token: string, request: Request) {
  const references = new URL(request.url).searchParams.getAll('buyNow');
  if (!references.length) return hashOpaqueToken(token);
  if (references.length !== 1 || !isBuyNowReference(references[0])) return null;
  return buyNowCartHash(await hashOpaqueToken(token), references[0]);
}

export async function checkoutRequestScope(token: string, request: Request) {
  const params = new URL(request.url).searchParams;
  const values = params.getAll('items');
  const selection = parseCartSelection(values[0], params.get('buyNow') ?? undefined);
  const destinations = params.getAll('split');
  const split = parseSplit(destinations[0], selection);
  if (values.length > 1 || destinations.length > 1 || selection === null || split === null) return null;
  const cartHash = await checkoutCartHash(token, request);
  return cartHash ? { cartHash, selection, split } : null;
}
