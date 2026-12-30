'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { formatPaisaExact } from '@/lib/marketplace/money-display';
import type {
  DeliveryChangeView,
  DeliveryReview,
} from '@/lib/orders/delivery-change';

type Props = { actorId: string; orderNumber: string; view: DeliveryChangeView };
const action =
  'min-h-11 rounded-lg bg-[#14213D] px-4 py-2 font-semibold text-white disabled:opacity-60';
const fieldClass =
  'block min-h-11 w-full min-w-0 rounded-lg border border-[#998B79] bg-white px-2 text-base';
const fields = [
  ['locality', 'Street or area', 160],
  ['ward', 'Ward', 2],
  ['landmark', 'Nearby landmark', 160],
  ['postalCode', 'Postal code', 12],
] as const;

export function DeliveryChange(props: Props) {
  return (
    <DeliveryForm
      key={props.actorId + props.orderNumber + props.view.version}
      {...props}
    />
  );
}

function DeliveryForm({ actorId, orderNumber, view }: Props) {
  const router = useRouter();
  const [review, setReview] = useState<DeliveryReview | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [edit, setEdit] = useState(() => {
    const { locality, ward, landmark, postalCode } = view.current;
    return { locality, ward, landmark, postalCode, useVerifiedPhone: false };
  });
  const dirty =
    edit.useVerifiedPhone ||
    fields.some(([field]) => edit[field].trim() !== view.current[field]);
  async function send() {
    if (busy || !dirty) return;
    setBusy(true);
    setError('');
    try {
      const result = await fetch(
        '/orders/' + encodeURIComponent(orderNumber) + '/delivery',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [ACTOR_INTENT_HEADER]: actorId,
          },
          body: JSON.stringify({
            action: review ? 'confirm' : 'review',
            sellerId: view.sellerId,
            version: view.version,
            ...edit,
            ...(review ? { confirmation: review.confirmation } : {}),
          }),
        },
      );
      const data = (await result.json()) as {
        error?: string;
        review?: DeliveryReview;
        saved?: boolean;
      } | null;
      if (result.ok && review && data?.saved) {
        router.refresh();
        return;
      }
      if (result.ok && !review && data?.review) setReview(data.review);
      else setError(data?.error || 'Refresh this order to check the result.');
    } catch {
      setError(
        'We could not check the result. Refresh this order before trying again.',
      );
    }
    setBusy(false);
  }
  const address = (v: DeliveryChangeView['current']) =>
    [
      v.ward && 'Ward ' + v.ward,
      v.locality,
      v.landmark && 'Near ' + v.landmark,
      view.municipality,
      view.district,
      v.postalCode,
    ]
      .filter(Boolean)
      .join(', ');
  return (
    <details className="min-w-0 border-t text-sm text-[#14213D]">
      <summary className="cursor-pointer py-3 font-semibold underline underline-offset-4">
        Correct delivery details
      </summary>
      <form
        data-form-id="commerce.delivery-change"
        className="space-y-3 pb-3 wrap-anywhere"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {review ? (
          <section
            aria-label="Delivery review"
            aria-live="polite"
            className="space-y-3"
          >
            <h3 className="font-semibold">Check where this parcel will go</h3>
            <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div>
                <dt className="font-semibold">Now</dt>
                <dd>
                  {address(view.current)}
                  <br />
                  {view.current.phone}
                </dd>
              </div>
              <div>
                <dt className="font-semibold">After you confirm</dt>
                <dd>
                  {address(review.next)}
                  <br />
                  {review.next.phone}
                </dd>
              </div>
              <div>
                <dt>Cash due now</dt>
                <dd className="font-semibold">
                  {formatPaisaExact(review.originalPaisa)}
                </dd>
              </div>
              <div>
                <dt>Cash due after the change</dt>
                <dd className="font-semibold">
                  {formatPaisaExact(review.revisedPaisa)}
                </dd>
              </div>
            </dl>
            <p>
              Both totals include {formatPaisaExact(review.deliveryPaisa)} for
              delivery. Your items and saved addresses stay the same.
            </p>
            <p>
              The courier will get the new details when the shop sends this
              parcel.
            </p>
          </section>
        ) : (
          <>
            <p>
              Correct this parcel’s address in {view.municipality},{' '}
              {view.district}. Only the street or area is required.
            </p>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              {fields.map(([field, label, max]) => (
                <label key={field} className="block min-w-0 space-y-1">
                  <span className="font-semibold">{label}</span>
                  <input
                    className={fieldClass}
                    value={edit[field]}
                    required={field === 'locality'}
                    maxLength={max}
                    inputMode={field === 'ward' ? 'numeric' : 'text'}
                    disabled={busy}
                    onChange={(e) => {
                      setEdit({ ...edit, [field]: e.target.value });
                      setError('');
                    }}
                  />
                </label>
              ))}
            </div>
            <p>Delivery phone · {view.current.phone}</p>
            {view.verifiedPhone ? (
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={edit.useVerifiedPhone}
                  onChange={(e) =>
                    setEdit({ ...edit, useVerifiedPhone: e.target.checked })
                  }
                />
                Use my verified phone {view.verifiedPhone} for this parcel
              </label>
            ) : null}
            <p>
              The shop can still start packing while you check. Once packing
              starts, contact support for help.
            </p>
          </>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <button className={action} disabled={busy || !dirty} type="submit">
            {review ? 'Confirm delivery details' : 'Review changes'}
          </button>
          {review ? (
            <button
              type="button"
              className="min-h-11 font-semibold underline"
              disabled={busy}
              onClick={() => {
                setReview(null);
                setError('');
              }}
            >
              Edit again
            </button>
          ) : null}
        </div>
        {!dirty ? <p>Change a detail to review it.</p> : null}
        {busy ? <output>{review ? 'Saving…' : 'Checking…'}</output> : null}
        {error ? <p role="alert">{error}</p> : null}
      </form>
    </details>
  );
}
