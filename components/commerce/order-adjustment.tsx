'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { MAX_ITEM_QUANTITY } from '@/lib/cart/storage';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { formatPaisaExact as money } from '@/lib/marketplace/money-display';
import { customerDateTime } from '@/lib/orders/customer-parcel-state';
import type {
  AdjustmentQuote,
  AdjustmentMethod,
} from '@/lib/orders/adjustment-quote';
import type { AdjustmentView } from '@/lib/orders/order-adjustment';

type Props = {
  actorId: string;
  audience: 'customer' | 'seller' | 'staff';
  orderNumber: string;
  view: AdjustmentView;
};
const primary =
  'min-h-11 rounded-lg bg-[#14213D] px-4 py-2 font-semibold text-white disabled:opacity-60';
const secondary = 'min-h-11 font-semibold underline underline-offset-4';
const select =
  'block min-h-11 w-full rounded-lg border border-[#998B79] bg-white px-2';

export function OrderAdjustment(props: Props) {
  return (
    <section
      id={
        props.audience === 'seller'
          ? 'order-change'
          : 'order-change-' + encodeURIComponent(props.view.sellerId)
      }
      aria-label="Order change"
      className="my-3 min-w-0 scroll-mt-24 rounded-xl border border-[#D4C2A6] bg-[#FCF9F4] p-4 text-sm text-[#14213D] [overflow-wrap:anywhere]"
    >
      <Review key={JSON.stringify(props)} {...props} />
      {props.audience === 'staff' && props.view.staffHistory?.length ? (
        <details className="mt-3 border-t border-[#D4C2A6]">
          <summary className="cursor-pointer min-h-11 py-3 font-semibold">
            Order change history
          </summary>
          <ol className="space-y-2">
            {props.view.staffHistory.map((row, i) => (
              <li key={i}>
                <p className="font-semibold">
                  {
                    {
                      ask: 'Buyer asked for a change',
                      offer: 'Shop agreed',
                      confirm: 'Buyer confirmed the replacement',
                      decline: 'Request declined',
                      withdraw: 'Buyer withdrew the request',
                      expire: 'Time ran out',
                    }[row.action]
                  }
                </p>
                <p>{customerDateTime(row.at)} Nepal time</p>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}

function Price({
  view,
  quote: q,
}: {
  view: AdjustmentView;
  quote: AdjustmentQuote;
}) {
  const lines = [
    ['Quantity', String(view.originalQuantity), String(q.quantity)],
    [
      'Items',
      money(view.originalSubtotal!),
      money(q.unit * q.quantity + (q.retained?.subtotal ?? 0)),
    ],
    [
      'Delivery',
      money(view.originalDelivery!),
      money(q.delivery + (q.retained?.delivery ?? 0)),
    ],
    [
      'Service fee',
      money(view.originalFee!),
      money(q.fee + (q.retained?.fee ?? 0)),
    ],
    [
      'Total',
      money(view.originalTotal!),
      money(q.total + (q.retained?.total ?? 0)),
    ],
    [
      'Payment',
      'Cash on delivery',
      q.method === 'cod' ? 'Cash on delivery' : 'Bank transfer',
    ],
  ];
  return (
    <>
      <table className="w-full table-fixed text-left text-sm">
        <caption className="py-2 text-left font-semibold">{view.name}</caption>
        <thead>
          <tr>
            <th scope="col">Cost</th>
            <th scope="col">Now</th>
            <th scope="col">{q.retained ? 'Both orders' : 'New order'}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(([label, old, next]) => (
            <tr key={label} className="border-t border-[#D4C2A6] align-top">
              <th className="py-2" scope="row">
                {label}
              </th>
              <td className="py-2 pr-1">{old}</td>
              <td className="py-2">{next}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {q.retained && (
        <div className="space-y-1 rounded-lg border bg-white p-3">
          <p className="font-semibold">You will have two orders</p>
          <p>Pay {money(q.total)} for this new parcel.</p>
          <p>
            Pay {money(q.retained.total)} for the other parcels on the original
            order.
          </p>
          <p>
            Each order has its own delivery and service fees. The other items
            stay the same.
          </p>
        </div>
      )}
      <p>
        New price per item {money(q.unit)}. Estimated delivery in {q.minDays}–
        {q.maxDays} days to the same address.
      </p>
      {q.method === 'manual_bank' ? (
        <p>
          Wait for the new order before paying. Follow the bank details and
          deadline on that order.
        </p>
      ) : null}
    </>
  );
}

function Review({ actorId, audience: role, orderNumber, view }: Props) {
  const router = useRouter();
  const owner = useOwnedFormScope(
    JSON.stringify([
      role,
      actorId,
      orderNumber,
      view.sellerId,
      view.previousId,
    ]),
  );
  const period = (hours = 24) => (hours === 1 ? '1 hour' : hours + ' hours');
  const quantityLimit = view.quantityLimit ?? MAX_ITEM_QUANTITY;
  const [quantity, setQuantity] = useState(
    Math.min(view.originalQuantity, quantityLimit),
  );
  const [method, setMethod] = useState<AdjustmentMethod>('cod');
  const [preview, setPreview] = useState<AdjustmentQuote | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState(false);
  const buyer = role === 'customer',
    open = view.action === 'ask' || view.action === 'offer';
  async function send(action: string) {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const response = await fetch(
        '/orders/' + encodeURIComponent(orderNumber) + '/adjustment',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [ACTOR_INTENT_HEADER]: actorId,
          },
          body: JSON.stringify({
            role,
            action,
            sellerId: view.sellerId,
            previousId: view.previousId,
            ...(action === 'preview' || action === 'ask'
              ? { quantity, method }
              : {}),
            ...(action === 'ask' ? { stamp: preview?.stamp } : {}),
            ...(action === 'confirm'
              ? { stamp: view.quote?.stamp, accepted }
              : {}),
          }),
        },
      );
      const data: { ok?: boolean; quote?: AdjustmentQuote; error?: string } =
        await response.json();
      if (!owner.isCurrent()) return;
      if (!response.ok || !data.ok) {
        setError(data.error || 'Refresh this order and try again.');
        setPending(false);
        return;
      }
      if (action === 'preview' && data.quote) {
        setPreview(data.quote);
        setPending(false);
        return;
      }
      router.refresh();
    } catch {
      if (!owner.isCurrent()) return;
      setError('Refresh the order to check what happened before trying again.');
      setPending(false);
    }
  }
  const feedback = error ? (
    <p role="alert" className="font-medium text-[#8A3326]">
      {error}
    </p>
  ) : pending ? (
    <output>Checking the order…</output>
  ) : null;
  if (role === 'staff' && (!open || view.cancelledSeparately))
    return (
      <div className="space-y-2">
        <h3 className="font-semibold">Order change closed</h3>
        <p>
          {view.name} · {view.originalQuantity} ordered, {view.quote?.quantity}{' '}
          requested.
        </p>
        <p>
          {view.cancelledSeparately
            ? 'The order was cancelled separately.'
            : view.action === 'confirm'
              ? 'The buyer confirmed the replacement.'
              : 'The original order was kept.'}
        </p>
        {view.staffReplacementId && view.replacement && (
          <Link
            className="inline-flex min-h-11 items-center font-semibold underline"
            href={
              '/admin/orders/' + encodeURIComponent(view.staffReplacementId)
            }
          >
            View replacement {view.replacement}
          </Link>
        )}
      </div>
    );
  if (view.replacement)
    return (
      <>
        <h3 className="font-semibold">
          {view.mixed ? 'This parcel was replaced' : 'This order was replaced'}
        </h3>
        <Link
          className="inline-flex min-h-11 items-center font-semibold underline"
          href={'/orders/' + encodeURIComponent(view.replacement)}
        >
          Open new order {view.replacement}
        </Link>
      </>
    );
  if (!open)
    return (
      <>
        {view.action ? (
          <output className="block">
            {view.action === 'expire'
              ? 'The request expired.'
              : view.action === 'withdraw'
                ? 'You withdrew the request.'
                : 'The request was declined.'}{' '}
            Your original order stays in place.
          </output>
        ) : null}
        <details>
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">
            {view.mixed
              ? 'Change this parcel’s quantity'
              : 'Change quantity or payment'}
          </summary>
          <div className="space-y-3 pt-2">
            {view.blocked ? (
              <p>
                {view.blocked}{' '}
                <Link href="#order-help" className="font-semibold underline">
                  Get help with this order
                </Link>
              </p>
            ) : preview ? (
              <>
                <Price view={view} quote={preview} />
                <p>
                  Asking pauses packing for up to{' '}
                  {period(preview.responseHours)}. The shop must agree first.
                  You share this time to check the price and decide. Your
                  original items stay reserved. The shop still needs enough
                  stock for the full new order.
                </p>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    className={primary}
                    disabled={pending}
                    onClick={() => send('ask')}
                  >
                    Ask the shop
                  </button>
                  <button
                    type="button"
                    className={secondary}
                    disabled={pending}
                    onClick={() => {
                      setPreview(null);
                      setError('');
                    }}
                  >
                    Edit again
                  </button>
                </div>
              </>
            ) : (
              <>
                {view.mixed && (
                  <p>
                    This parcel will move to a new cash order. You can check
                    both totals first.
                  </p>
                )}
                <p>
                  {view.name} · {view.originalQuantity} ordered. Check today’s
                  price and stock for a new order. You and the shop have up to{' '}
                  {period(view.responseHours)} to reply once you ask.
                </p>
                {quantityLimit < MAX_ITEM_QUANTITY && (
                  <p>
                    You can order up to {quantityLimit} of this item.
                    {view.originalQuantity > quantityLimit &&
                      ' Your original quantity stays the same unless you confirm a new order.'}
                  </p>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <label>
                    New quantity
                    <select
                      className={select}
                      value={quantity}
                      disabled={pending || quantityLimit === 1}
                      onChange={(e) => setQuantity(Number(e.target.value))}
                    >
                      {Array.from({ length: quantityLimit }, (_, i) => (
                        <option key={i + 1}>{i + 1}</option>
                      ))}
                    </select>
                  </label>
                  {view.bank ? (
                    <label>
                      Payment
                      <select
                        className={select}
                        value={method}
                        disabled={pending}
                        onChange={(e) =>
                          setMethod(e.target.value as AdjustmentMethod)
                        }
                      >
                        <option value="cod">Cash on delivery</option>
                        <option value="manual_bank">Bank transfer</option>
                      </select>
                    </label>
                  ) : (
                    <p>
                      Cash on delivery is the only available payment method.
                    </p>
                  )}
                </div>
                {quantity === view.originalQuantity && method === 'cod' ? (
                  <p>
                    {quantityLimit === 1
                      ? 'Choose bank transfer to see the new total.'
                      : `Choose a different quantity${view.bank ? ' or payment method' : ''} to see the new total.`}
                  </p>
                ) : null}
                <button
                  type="button"
                  className={primary}
                  disabled={
                    pending ||
                    (quantity === view.originalQuantity && method === 'cod')
                  }
                  onClick={() => send('preview')}
                >
                  Check new total
                </button>
              </>
            )}
            {feedback}
          </div>
        </details>
      </>
    );
  const canConfirm = buyer && view.action === 'offer' && !view.blocked;
  const canOffer = role === 'seller' && view.action === 'ask' && !view.blocked;
  return (
    <div className="space-y-3">
      <h3 className="font-semibold">
        {view.action === 'offer'
          ? buyer
            ? 'The shop agreed. Check the new order.'
            : 'Waiting for the customer'
          : buyer
            ? 'Waiting for the shop'
            : 'Check the order change'}
      </h3>
      {buyer ? (
        <Price view={view} quote={view.quote as AdjustmentQuote} />
      ) : (
        <p>
          {view.name} · {view.originalQuantity} ordered, {view.quote?.quantity}{' '}
          requested. New buyer price per item {money(view.quote!.unit)}.{' '}
          {view.quote!.method === 'manual_bank'
            ? 'The buyer wants to switch from cash to a bank transfer. Wait for payment approval before packing.'
            : 'Payment stays cash on delivery.'}
        </p>
      )}
      {view.expires ? (
        <p>
          Packing is paused until a decision or {customerDateTime(view.expires)}{' '}
          Nepal time. If time runs out, the original order stays in place.
        </p>
      ) : null}
      {view.blocked ? <p>{view.blocked}</p> : null}
      {canConfirm ? (
        <>
          <p>
            {view.mixed
              ? 'Confirming cancels just this parcel and places a new cash order. Your other items stay on the first order.'
              : 'Confirming cancels this order and places a new one.'}{' '}
            We’ll check the price and stock once more. No money moves now.
          </p>
          <p>
            Read the{' '}
            <Link className="underline" href="/terms" target="_blank">
              customer terms
            </Link>
            ,{' '}
            <Link className="underline" href="/returns" target="_blank">
              returns and refunds policy
            </Link>{' '}
            and{' '}
            <Link className="underline" href="/privacy" target="_blank">
              privacy notice
            </Link>
            .
          </p>
          <label className="flex min-h-11 items-center gap-2">
            <input
              className="size-5 shrink-0"
              type="checkbox"
              checked={accepted}
              disabled={pending}
              onChange={(e) => setAccepted(e.target.checked)}
            />
            I agree to the terms and returns policy for the new order.
          </label>
        </>
      ) : null}
      {canOffer ? (
        <p>
          Check the new quantity and price. The customer must confirm before you
          pack the new order.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {canConfirm ? (
          <button
            type="button"
            className={primary}
            disabled={pending || !accepted}
            onClick={() => send('confirm')}
          >
            {view.mixed
              ? 'Cancel and replace parcel'
              : 'Cancel and replace order'}
          </button>
        ) : null}
        {canOffer ? (
          <button
            type="button"
            className={primary}
            disabled={pending}
            onClick={() => send('offer')}
          >
            Agree to the change
          </button>
        ) : null}
        <button
          type="button"
          className={secondary}
          disabled={pending}
          onClick={() => send(buyer ? 'withdraw' : 'decline')}
        >
          {buyer ? 'Keep original order' : 'Decline and keep original order'}
        </button>
      </div>
      {feedback}
    </div>
  );
}
