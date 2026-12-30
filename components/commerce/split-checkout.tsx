'use client';

import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { notifyPublicCartStorage, usePublicCartStorage } from '@/hooks/use-public-cart-storage';
import { cartSelection, checkoutPath, parseCartSelection, parseSplit } from '@/lib/cart/checkout-scope';
import { hashOpaqueToken } from '@/lib/cart/session';
import { splitReference, type SplitChoice } from '@/lib/cart/split-checkout';
import { MAX_CART_LINES } from '@/lib/cart/storage';
import type { CheckoutParcel } from '@/lib/checkout/parcel-display';
import { formatPaisaExact } from '@/lib/marketplace/money-display';

type Step = { selection: string; split: string };
type Plan = { steps: Step[]; completed: number; last?: string };
type Shop = CheckoutParcel<{ id: string; tradingName: string; quantity: number; pricePaisa: number | null }>;

const planKey = (userId: string) => 'hb:split:' + userId;
const path = (step: Step) => checkoutPath('/checkout', undefined, step.selection, step.split);
const link = 'inline-flex min-h-11 items-center font-semibold underline underline-offset-2';
const primary = 'flex min-h-12 w-full items-center justify-center rounded-lg bg-[#a8232e] px-3 text-center text-base font-semibold text-white hover:bg-[#8d1b25] disabled:opacity-50';

// This tab holds only opaque references. The guide cannot place an order,
// infer a sale from a missing row, or access an address on another account.
function parsePlan(raw: string | undefined | null) {
  if (!raw) return;
  try {
    const plan = JSON.parse(raw) as Plan;
    if (!Array.isArray(plan.steps) || plan.steps.length < 2 || plan.steps.length > MAX_CART_LINES ||
        !Number.isInteger(plan.completed) || plan.completed < 0 || plan.completed > plan.steps.length ||
        (plan.completed && !/^[0-9a-f]{64}$/.test(plan.last ?? ''))) return;
    if (plan.steps.some(({ selection, split }) => !selection || parseCartSelection(selection) !== selection ||
      !split || parseSplit(split, selection) !== split)) return;
    // Parsing the combined scope also rejects overlaps and oversized plans.
    if (!parseCartSelection(plan.steps.map(step => step.selection).join(','))) return;
    return plan;
  } catch { return; }
}

function savePlan(userId: string, plan?: Plan) {
  const key = planKey(userId);
  if (plan) sessionStorage.setItem(key, JSON.stringify(plan));
  else sessionStorage.removeItem(key);
  notifyPublicCartStorage(key);
}

export async function confirmSplitStep(userId: string, split: string, orderNumber: string) {
  try {
    const last = await hashOpaqueToken(orderNumber);
    const plan = parsePlan(sessionStorage.getItem(planKey(userId)));
    if (plan?.steps[plan.completed]?.split === split) {
      savePlan(userId, { ...plan, completed: plan.completed + 1, last });
    }
  } catch { /* Storage loss cannot undo the order or prevent payment. */ }
}

export function SplitReceipt({ userId, receiptRef }: { userId: string; receiptRef: string }) {
  const plan = parsePlan(usePublicCartStorage(planKey(userId)));
  if (!plan || plan.last !== receiptRef) return null;
  const remaining = plan.steps.length - plan.completed;
  return <section aria-label="Separate orders" className="mb-5 rounded-xl border border-[#e3d6c3] bg-white px-5 py-3 text-sm">
    <h2 className="text-base font-semibold">Order {plan.completed} of {plan.steps.length} placed</h2>
    <p className="mt-1">Each order has its own payment and tracking.</p>
    {remaining > 0 && <Link className={link + ' mr-5'} href="/cart">Continue with the next address</Link>}
    <Link className={link} href="/account/orders">See all my orders</Link>
  </section>;
}

export function SplitCheckoutHeading({ userId, split }: { userId: string; split: string }) {
  const plan = parsePlan(usePublicCartStorage(planKey(userId)));
  return <strong>{plan?.steps[plan.completed]?.split === split
    ? 'Order ' + (plan.completed + 1) + ' of ' + plan.steps.length
    : 'Separate order'}</strong>;
}

export function SplitCartActions({ userId, choices, shops, enabled, blocked, busy, skipped, children }: {
  userId?: string; choices: readonly SplitChoice[]; shops: readonly Shop[];
  enabled: boolean; blocked: boolean; busy: boolean; skipped: ReadonlySet<string>; children?: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [assigned, setAssigned] = useState(new Map<string, string>());
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const saved = usePublicCartStorage(userId ? planKey(userId) : null);
  const plan = parsePlan(saved);
  const next = plan?.steps[plan.completed];
  const canStart = enabled && shops.length > 1;
  if (userId && plan && next) {
    const ids = next.selection.split(',');
    const unchecked = ids.some(id => skipped.has(id));
    const selected = shops.filter(shop => shop.items.some(item => ids.includes(item.id)));
    const missing = selected.flatMap(shop => shop.items.filter(item => ids.includes(item.id))).length !== ids.length;
    return <div className="mt-3 space-y-2 text-sm">
      <p className="font-semibold">Separate orders · {plan.completed} of {plan.steps.length} placed</p>
      <p>Check your orders if you missed a reply. Other items stay in your cart.</p>
      <Link className={link} href="/account/orders">Check my orders</Link>
      {enabled && !busy && !unchecked ? <>
        {!missing && <p className="wrap-anywhere">Next · {selected.map(shop => shop.sellerName).join(', ')}</p>}
        <Link className={primary} href={path(next)}>
          {missing ? 'Check the last attempt' : 'Review order ' + (plan.completed + 1) + ' of ' + plan.steps.length}
        </Link>
      </> : <output className="block">{busy ? 'Finish the cart change first.'
        : unchecked ? 'You unchecked an item for the next address. Select it again or reset the choices.'
          : 'Separate orders are paused. Try again later.'}</output>}
      <p>Resetting the choices keeps your items and any orders already placed.</p>
      <button type="button" className={link} onClick={() => {
        try { savePlan(userId); setEditing(false); }
        catch { setError('We couldn’t reset these choices. Reload your cart.'); }
      }}>Reset address choices</button>
      {error && <p role="alert">{error}</p>}
    </div>;
  }
  if (!editing || !canStart || blocked || !userId || choices.length < 2) return <>
    {children}
    {canStart && !blocked && <div className="mt-2 text-center text-sm">
      {!userId ? <Link className={link} href="/login?return_to=%2Fcart">Sign in to send to different addresses</Link>
        : choices.length < 2 ? <Link className={link} href="/account/addresses">Save two addresses to send to different places</Link>
          : <button type="button" className={link} onClick={() => setEditing(true)}>Send to different addresses</button>}
    </div>}
  </>;

  const groups = new Map<string, Shop[]>();
  for (const shop of shops) {
    const ref = assigned.get(shop.sellerId) ?? choices[0].reference;
    const group = groups.get(ref) ?? [];
    group.push(shop);
    groups.set(ref, group);
  }

  async function start(customer: string) {
    setStarting(true);
    setError('');
    try {
      const steps = await Promise.all([...groups].map(async ([ref, group]) => {
        const selection = cartSelection(group.flatMap(shop => shop.items));
        return { selection, split: await splitReference(ref, selection) };
      }));
      savePlan(customer, { steps, completed: 0 });
      window.location.assign(path(steps[0]));
    } catch {
      setError('We couldn’t save these choices. Allow storage in this tab and try again.');
      setStarting(false);
    }
  }

  return <section aria-label="Send to different addresses" className="mt-4 min-w-0 space-y-3 text-sm wrap-anywhere">
    <p>Choose one address per shop. Each shop sends its own parcel.</p>
    {shops.map(shop => <label className="block font-semibold" key={shop.sellerId}>
      {shop.sellerName}
      <select className="mt-1 block min-h-11 w-full min-w-0 max-w-full rounded-lg border border-[#d5c1a5] bg-white px-2 text-base font-normal"
        value={assigned.get(shop.sellerId) ?? choices[0].reference} disabled={starting}
        onChange={event => setAssigned(new Map(assigned).set(shop.sellerId, event.target.value))}>
        {choices.map(choice => <option key={choice.reference} value={choice.reference}>
          {choice.label} · {choice.locality}, {choice.district}
        </option>)}
      </select>
    </label>)}
    <ol className="divide-y divide-[#e3d6c3] border-y border-[#e3d6c3]" aria-live="polite">
      {[...groups].map(([ref, group], index) => {
        const choice = choices.find(row => row.reference === ref);
        const subtotal = group.flatMap(shop => shop.items).reduce((sum, item) => sum + item.quantity * (item.pricePaisa ?? 0), 0);
        return <li className="py-3" key={ref}>
          <strong>Order {index + 1} · {choice?.label}</strong>
          <p>{choice?.locality}, {choice?.district}</p>
          <p>{group.map(shop => shop.sellerName).join(', ')}</p>
          <p>Items · {formatPaisaExact(subtotal)}</p>
        </li>;
      })}
    </ol>
    <p>Confirm and pay for each address separately. Check delivery, fees and discounts before you place each order.</p>
    <p>Keep this tab open. Come back to your cart to continue.</p>
    {groups.size < 2 && <output className="block font-semibold">Choose another address for at least one shop.</output>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className={primary} disabled={groups.size < 2 || starting} onClick={() => void start(userId)}>
      {starting ? 'Opening checkout…' : 'Review order 1 of ' + groups.size}
    </button>
    <button type="button" className={link} onClick={() => setEditing(false)}>Use one address</button>
  </section>;
}
