'use client';

import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { formatPaisaExact } from '@/lib/marketplace/money-display';
import type {
  CombinedWorkspace,
  CombinedAction,
} from '@/lib/orders/combined-shipping';
import {
  deliveryFailureReasonLabel,
  deliveryFailureReasons,
  readDeliveryFailureReason,
} from '@/lib/shipping/delivery-failure';
import { packedWeightMaxGrams } from '@/lib/shipping/packed-weight';

const title: Record<CombinedAction, string> = {
  propose: 'Save quote',
  approve: 'Approve pickup',
  cancel: 'Cancel plan',
  book: 'Record pickup',
  deliver: 'Confirm delivery',
  fail: 'Report missed delivery',
  retry: 'Retry delivery',
  return_to_origin: 'Start return',
  receive_return: 'Confirm return',
};
const status = {
  ready: 'Ready to check',
  propose: 'Quote saved',
  approve: 'Pickup approved',
  cancel: 'Plan cancelled',
  book: 'With courier',
  deliver: 'Delivered',
  fail: 'Missed delivery',
  retry: 'Out again',
  return_to_origin: 'On the way back',
  receive_return: 'Returned',
};
const confirm: Record<CombinedAction, string> = {
  propose:
    'I checked both sealed parcels, their weight and the courier’s written quote.',
  approve:
    'I checked the original quote, outer seal and courier with the warehouse. Only one pickup may be booked.',
  cancel:
    'I checked that the courier has no booking or parcel. This cancels only the plan. It does not release either parcel or cancel the order.',
  book: 'The courier took both sealed parcels in one package. The receipt shows this quote, seal and tracking number.',
  deliver: 'The courier confirmed delivery of both parcels.',
  fail: 'The courier confirmed that neither parcel arrived.',
  retry: 'The courier has both parcels and is trying again.',
  return_to_origin: 'The courier is returning both parcels.',
  receive_return: 'I checked both parcels back in with the return team.',
};
const field =
  'mt-1 block min-h-11 min-w-0 w-full rounded-lg border border-[#8a918e] bg-white px-3 text-base font-normal';
const main =
  'inline-flex min-h-11 items-center justify-center rounded-lg bg-[#14213D] px-4 py-2 font-semibold text-white disabled:opacity-60';
const other =
  'inline-flex min-h-11 items-center justify-center rounded-lg border bg-white px-4 py-2 font-semibold';
const date = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kathmandu',
  dateStyle: 'medium',
  timeStyle: 'short',
});
type Row = CombinedWorkspace['rows'][number];
type Props = { actorId: string; data: CombinedWorkspace; local?: boolean };
function Editor({
  actorId,
  row,
  data,
  action,
  close,
}: { row: Row; action: CombinedAction; close: () => void } & Props) {
  const owner = useOwnedFormScope(actorId + row.expectedRevision);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [attempt, setAttempt] = useState<{ body: string; id: string }>();
  const total = row.snapshot.pieces.reduce((n, p) => n + p.grams, 0);
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const fee = form.get('quotePaisa');
    const amount = typeof fee === 'string' ? fee : '';
    const [rupees, paisa = ''] = amount.split('.');
    if (action === 'propose' && !/^\d{1,7}(?:\.\d{1,2})?$/.test(amount)) {
      setError('Enter rupees with up to two digits after the point.');
      return;
    }
    const body = {
      orderId: row.snapshot.orderId,
      jobIds: row.snapshot.pieces.map((p) => p.jobId),
      expectedRevision: row.expectedRevision,
      reason: form.get('reason'),
      action,
      confirmed: form.has('confirmed'),
      ...(action === 'propose'
        ? {
            partnerId: form.get('partnerId'),
            weightGrams: Number(form.get('weightGrams')),
            quotePaisa: Number(rupees) * 100 + Number(paisa.padEnd(2, '0')),
            quoteReference: form.get('quoteReference'),
            sealReference: form.get('sealReference'),
          }
        : action === 'book'
          ? { trackingCode: form.get('trackingCode') }
          : action === 'fail'
            ? { failureReason: form.get('failureReason') }
            : {}),
    };
    const serialized = JSON.stringify(body);
    const requestId =
      attempt?.body === serialized ? attempt.id : crypto.randomUUID();
    setAttempt({ body: serialized, id: requestId });
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/orders/combined-shipping', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ACTOR_INTENT_HEADER]: actorId,
        },
        body: JSON.stringify({ ...body, requestId }),
      });
      const saved = (await res.json()) as {
        receipt?: { id: string };
        error?: string;
      };
      if (!owner.isCurrent()) return;
      if (!res.ok || !saved.receipt?.id) {
        setError(saved.error ?? 'Refresh and check the latest receipt.');
        return;
      }
      window.location.hash =
        action === 'deliver' ||
        action === 'receive_return' ||
        action === 'cancel'
          ? 'history'
          : 'order-' + row.snapshot.orderId;
      window.location.reload();
    } catch {
      if (owner.isCurrent())
        setError(
          'Check the receipts before trying again. You can send the same details again safely.',
        );
    } finally {
      if (owner.isCurrent()) setBusy(false);
    }
  }
  return (
    <form
      data-form-id="staff.combined-shipping"
      className="min-w-0 rounded-xl bg-[#f6f3ec] p-4"
      onSubmit={submit}
    >
      <fieldset className="min-w-0 space-y-4" disabled={busy}>
        <legend className="mb-2 text-lg font-bold">{title[action]}</legend>
        {action === 'propose' && (
          <>
            <p>
              Keep each shop’s seal intact. Use one outer package. After saving,
              you can check the quote and approve pickup yourself.
            </p>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <label className="min-w-0 font-semibold">
                Courier
                <select
                  name="partnerId"
                  className={field}
                  required
                  defaultValue=""
                >
                  <option value="">Choose a courier</option>
                  {data.partners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="min-w-0 font-semibold">
                Total weight in grams
                <input
                  type="number"
                  className={field}
                  min={total}
                  max={packedWeightMaxGrams}
                  step={1}
                  name="weightGrams"
                  required
                />
                <span className="text-sm font-normal">
                  Include the outer package. {total} to {packedWeightMaxGrams}{' '}
                  g.
                </span>
              </label>
              <label className="min-w-0 font-semibold">
                Quoted fee in rupees
                <input
                  className={field}
                  inputMode="decimal"
                  maxLength={10}
                  name="quotePaisa"
                  placeholder="145.00"
                  required
                />
              </label>
              <label className="min-w-0 font-semibold">
                Quote number
                <input
                  className={field}
                  name="quoteReference"
                  minLength={4}
                  maxLength={80}
                  required
                />
              </label>
              <label className="min-w-0 font-semibold">
                Outer seal number
                <input
                  className={field}
                  name="sealReference"
                  minLength={4}
                  maxLength={80}
                  required
                />
              </label>
            </div>
          </>
        )}
        {action === 'approve' && (
          <p>
            Check the saved details against the written quote and the seal.
            Approval holds both parcels here until a pickup is recorded or the
            plan is cancelled. Arrange pickup once with the courier.
          </p>
        )}
        {action === 'book' && (
          <>
            <p>
              This marks both parcels as sent and releases them from storage.
              Use the existing courier receipt. If saving fails, check Recent
              receipts before trying again. Do not arrange another pickup.
            </p>
            <label className="block font-semibold">
              Tracking number
              <input
                className={field}
                name="trackingCode"
                minLength={4}
                maxLength={80}
                required
              />
            </label>
          </>
        )}
        {action === 'fail' && (
          <label className="block font-semibold">
            Reason for missed delivery
            <select
              name="failureReason"
              className={field}
              required
              defaultValue=""
            >
              <option value="">Choose a reason</option>
              {deliveryFailureReasons.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="block font-semibold">
          Staff note
          <input
            className={field}
            name="reason"
            minLength={8}
            maxLength={300}
            required
          />
          <span className="text-sm font-normal">
            Give the reason or receipt number. Leave out names, phone numbers
            and addresses.
          </span>
        </label>
        <label className="flex min-h-11 items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-5 shrink-0"
            name="confirmed"
            required
          />
          {confirm[action]}
        </label>
        {error && (
          <p role="alert" className="text-[#872731]">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <button type="submit" className={main}>
            {busy ? 'Saving…' : title[action]}
          </button>
          <button type="button" className={other} onClick={close}>
            Go back
          </button>
        </div>
      </fieldset>
    </form>
  );
}
function PairCard({ row, ...props }: { row: Row } & Props) {
  const { snapshot, plan } = row;
  const [selected, choose] = useState<CombinedAction>();
  return (
    <article
      id={'order-' + snapshot.orderId}
      className="min-w-0 scroll-mt-24 space-y-4 rounded-2xl border bg-white p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 text-lg font-bold">
          <Link
            href={'/admin/orders/' + encodeURIComponent(snapshot.orderId)}
            className="underline"
          >
            {snapshot.orderNumber}
          </Link>
        </h2>
        <p className="rounded-lg bg-[#e1eee8] px-3 py-2 text-sm font-bold text-[#205544]">
          {status[row.stage]}
        </p>
      </div>
      <ul className="grid min-w-0 gap-3 sm:grid-cols-2">
        {snapshot.pieces.map((p) => (
          <li key={p.jobId} className="min-w-0 rounded-xl border p-3">
            <p className="font-semibold">
              {p.shop} · {p.grams} g
            </p>
            <p className="text-sm text-[#465573]">
              {plan?.trackingCode ? 'Packed at ' : ''}
              {p.bin}
            </p>
            <p className="text-sm text-[#465573]">
              Storage receipt {p.receipt}
            </p>
          </li>
        ))}
      </ul>
      <p>
        Delivery on the buyer’s receipt{' '}
        <strong>{formatPaisaExact(snapshot.originalPaisa)}</strong>. This stays
        the same.
      </p>
      {plan && (
        <div className="space-y-1 border-l-4 border-[#b88551] pl-3">
          <p className="font-semibold">
            {plan.partner} · {plan.weightGrams} g · Quote{' '}
            {formatPaisaExact(plan.quotePaisa)}
          </p>
          <p className="text-sm">
            Quote {plan.quoteReference} · Outer seal {plan.sealReference}
          </p>
          {plan.action === 'fail' && (
            <p>
              Reason ·{' '}
              {deliveryFailureReasonLabel(
                readDeliveryFailureReason(plan.failureReason) ?? null,
              )}
            </p>
          )}
          {plan.trackingCode && (
            <p>
              Shared tracking <strong>{plan.trackingCode}</strong>
            </p>
          )}
        </div>
      )}
      {row.blocked && (
        <p className="rounded-xl bg-[#fff5de] p-3">{row.blocked}</p>
      )}
      {selected ? (
        <Editor
          {...props}
          row={row}
          action={selected}
          close={() => choose(undefined)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          {row.actions.map((a, i) => (
            <button
              type="button"
              key={a}
              className={i === 0 && a !== 'cancel' ? main : other}
              onClick={() => choose(a)}
            >
              {title[a]}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}

export function CombinedShipping(props: Props) {
  const { data } = props;
  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      {props.local && (
        <p className="rounded-xl border bg-[#fff5de] p-4">
          <strong>Local test only.</strong> Use sample receipts and tracking
          numbers. Do not contact a courier or send a package.
        </p>
      )}
      <p className="max-w-3xl leading-relaxed">
        Two sealed parcels from different shops can travel together when they
        share a paid order, one address and one warehouse. The courier quote is
        for staff. It does not change the buyer’s receipt or the shops’
        earnings.
      </p>
      {!data.active ? (
        <p className="rounded-xl bg-[#fff5de] p-4">
          New groups are off. Keep tracking parcels already sent. Super Admin
          can change this in the{' '}
          <Link
            className="font-semibold underline"
            href="/admin/control-centre?view=setup"
          >
            Control Centre
          </Link>
          .
        </p>
      ) : !data.ready ? (
        <p className="rounded-xl bg-[#fff5de] p-4">
          We can’t check parcel weights, delivery issues or courier records yet.
          Ask the site team to check these tools.
        </p>
      ) : !data.partners.length ? (
        <p className="rounded-xl bg-[#fff5de] p-4">
          Choose an active courier with manual bookings and a working tracking
          link in{' '}
          <Link
            className="font-semibold underline"
            href="/admin/orders/delivery-partners"
          >
            Delivery partners
          </Link>
          .
        </p>
      ) : null}
      {data.rows.map((row) => (
        <PairCard key={row.expectedRevision} row={row} {...props} />
      ))}
      {data.active && data.ready && !data.rows.length && (
        <p className="rounded-xl border p-4">
          No matching parcels yet. Check that storage is on for both shops and
          that both sealed parcels have a weight and a bin at the same site.
        </p>
      )}
      <section
        id="history"
        className="scroll-mt-24 space-y-3 rounded-2xl border bg-white p-4 sm:p-6"
      >
        <h2 className="text-xl font-bold">Recent receipts</h2>
        {!data.history.length && <p>No receipts yet.</p>}
        {data.history.map((entry) => (
          <details key={entry.id} className="min-w-0 border-t">
            <summary className="min-h-11 cursor-pointer py-3 font-semibold">
              {entry.orderNumber} · {status[entry.action]}
            </summary>
            <div className="space-y-1 pb-2 text-sm">
              <p>
                {date.format(entry.at)} Nepal time · {entry.by} ·{' '}
                {entry.partner} · {entry.weightGrams} g
              </p>
              <p>
                {entry.pieces.map((p) => p.shop).join(' and ')} · Outer seal{' '}
                {entry.sealReference}
              </p>
              {entry.pieces.map((p) => (
                <p key={p.jobId}>
                  {p.shop} · {p.bin} · Storage receipt {p.receipt}
                </p>
              ))}
              <p>
                Quote {entry.quoteReference} ·{' '}
                {formatPaisaExact(entry.quotePaisa)}. Buyer’s delivery charge{' '}
                {formatPaisaExact(entry.originalPaisa)}.
              </p>
              {entry.trackingCode && (
                <p>Shared tracking {entry.trackingCode}</p>
              )}
              {entry.action === 'fail' && (
                <p>
                  Reason ·{' '}
                  {deliveryFailureReasonLabel(
                    readDeliveryFailureReason(entry.failureReason) ?? null,
                  )}
                </p>
              )}
              <p>{entry.reason}</p>
              <p>Receipt {entry.id}</p>
            </div>
          </details>
        ))}
      </section>
    </div>
  );
}
