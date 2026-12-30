'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { formatPaisaExact } from '@/lib/marketplace/money-display';
import { customerDateTime } from '@/lib/orders/customer-parcel-state';
import {
  packingChoices,
  packingOpen,
  packingReasons,
  type PackingAction,
  type PackingRole,
  type PackingView,
} from '@/lib/orders/packing-options';

const actionClass =
  'min-h-11 rounded-lg bg-[#14213D] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60';
const linkClass = 'min-h-11 text-sm font-semibold underline underline-offset-4';
const selectClass =
  'block min-h-11 w-full min-w-0 max-w-full rounded-lg border border-[#998B79] bg-white px-2 text-sm';

type Props = {
  audience: PackingRole;
  actorId: string | null;
  orderNumber: string;
  view: PackingView;
};
export function PackingChange(props: Props) {
  return (
    <PackingForm
      key={JSON.stringify([
        props.audience,
        props.actorId,
        props.orderNumber,
        props.view,
      ])}
      {...props}
    />
  );
}

function PackingForm({ orderNumber, actorId, audience: role, view }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [choice, setChoice] = useState(''),
    [reason, setReason] = useState('');
  const { previous, totalPaisa, blocked, cancelled } = view;
  const customer = role === 'customer';
  const hours = view.responseHours ?? 24;
  const open = packingOpen(previous?.action) && !cancelled;
  async function send(action: PackingAction) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await fetch(
        '/orders/' + encodeURIComponent(orderNumber) + '/packing',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [ACTOR_INTENT_HEADER]: actorId ?? '',
          },
          body: JSON.stringify({
            role,
            sellerId: view.sellerId,
            previousId: previous?.id ?? null,
            action,
            ...(customer && action !== 'withdraw' ? { totalPaisa } : {}),
            ...(action === 'ask' ? { choice, responseHours: hours } : {}),
            ...(action === 'decline' ? { reason } : {}),
          }),
        },
      );
      const data = (await result.json()) as {
        ok?: boolean;
        error?: string;
      } | null;
      if (!result.ok || data?.ok !== true) {
        setError(data?.error || 'Refresh this order to check the result.');
        setBusy(false);
        return;
      }
      router.refresh();
    } catch {
      setError(
        'We could not check the result. Refresh this order before trying again.',
      );
      setBusy(false);
    }
  }
  const totals =
    totalPaisa !== undefined && !blocked ? (
      <dl className="flex flex-wrap gap-x-6 gap-y-1">
        <div>
          <dt>Order now</dt>
          <dd className="font-semibold">{formatPaisaExact(totalPaisa)}</dd>
        </div>
        <div>
          <dt>With this change</dt>
          <dd className="font-semibold">{formatPaisaExact(totalPaisa)}</dd>
        </div>
      </dl>
    ) : null;
  const feedback = (
    <>
      {busy ? <output>Saving…</output> : null}
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
  const request =
    view.canAsk && customer ? (
      <details className="min-w-0 border-t text-sm">
        <summary className="cursor-pointer py-3 font-semibold underline underline-offset-4">
          Ask to change the packing
        </summary>
        <div className="space-y-3 pb-3">
          <p>
            Packing will pause for this parcel while the shop checks. If the
            shop agrees, come back here to confirm. You can also keep the
            original packing. You and the shop have {hours}{' '}
            {hours === 1 ? 'hour' : 'hours'} to agree. After that, the shop
            will keep the original packing.
          </p>
          <label className="block space-y-1">
            <span className="font-semibold">How should the shop pack it?</span>
            <select
              className={selectClass}
              disabled={busy}
              value={choice}
              onChange={(e) => setChoice(e.target.value)}
            >
              <option value="">Choose one</option>
              {Object.entries(packingChoices).map(([id, text]) => (
                <option key={id} value={id}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          {totals}
          <p>
            Your items, payment and delivery address stay the same. The wait may
            delay pickup.
          </p>
          <button
            type="button"
            className={actionClass}
            disabled={!choice || busy}
            onClick={() => void send('ask')}
          >
            Send packing request
          </button>
          {!previous ? feedback : null}
        </div>
      </details>
    ) : null;
  if (!previous) return request;
  const message = cancelled
    ? 'This parcel was cancelled. No packing is needed.'
    : previous.action === 'confirm'
      ? 'The customer and shop agreed to this packing.'
      : previous.action === 'expire'
        ? 'Time ran out. The shop will keep the original packing.'
        : previous.action === 'withdraw'
          ? 'The customer chose to keep the original packing.'
          : previous.action === 'decline'
            ? 'The original packing stays. ' +
              (previous.reason ? packingReasons[previous.reason] : '')
            : blocked
              ? 'The order changed. Keep the original packing or ask for help.'
              : previous.action === 'ask'
                ? 'Packing is paused while the shop checks this request.'
                : customer
                  ? 'The shop agreed. Confirm once to let the shop pack this way. This choice will be final.'
                  : 'Packing is paused until the customer confirms.';
  return (
    <section className="min-w-0 space-y-2 rounded-xl border border-[#D4C2A6] bg-[#FCF9F4] p-3 text-sm text-[#14213D]">
      <h3 className="font-semibold">Packing request</h3>
      <p>{packingChoices[previous.choice]}</p>
      <p>{message}</p>
      <p className="text-xs">{customerDateTime(previous.at)} Nepal time</p>
      {open && previous.expiresAt ? (
        <p>
          Confirm by {customerDateTime(previous.expiresAt)} Nepal time or the
          original packing stays.
        </p>
      ) : null}
      {open && customer ? (
        <>
          {totals}
          <div className="flex flex-wrap items-center gap-x-4">
            {previous.action === 'offer' && !blocked ? (
              <button
                type="button"
                disabled={busy}
                className={actionClass}
                onClick={() => void send('confirm')}
              >
                Confirm new packing
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy}
              className={linkClass}
              onClick={() => void send('withdraw')}
            >
              Keep original packing
            </button>
          </div>
        </>
      ) : null}
      {open && !customer ? (
        <>
          {role === 'seller' && previous.action === 'ask' && !blocked ? (
            <>
              <p>
                Agree only if you can do this safely for free. Wait for the
                customer to confirm before you pack.
              </p>
              <button
                type="button"
                disabled={busy}
                className={actionClass}
                onClick={() => void send('offer')}
              >
                Agree to pack this way
              </button>
            </>
          ) : null}
          <details>
            <summary className="cursor-pointer py-3 font-semibold underline">
              Decline the request
            </summary>
            <label className="block space-y-1">
              <span>Choose a reason to show the customer</span>
              <select
                value={reason}
                className={selectClass}
                disabled={busy}
                onChange={(e) => setReason(e.target.value)}
              >
                <option value="">Choose one</option>
                {Object.entries(packingReasons).map(([id, text]) => (
                  <option key={id} value={id}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <p className="my-2">
              This ends the request. All other checks still apply before
              packing.
            </p>
            <button
              type="button"
              disabled={busy || !reason}
              className={actionClass}
              onClick={() => void send('decline')}
            >
              Keep original packing
            </button>
          </details>
        </>
      ) : null}
      {request}
      {feedback}
    </section>
  );
}
