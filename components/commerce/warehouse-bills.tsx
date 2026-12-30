'use client';

import { useState, type SubmitEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { WarehouseBill } from '@/lib/orders/warehouse-billing';

const when = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kathmandu',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const button =
  'min-h-11 rounded-lg border bg-white px-4 py-2 font-semibold disabled:opacity-50';
export const warehouseMoney = (amount: number) =>
  'NPR ' + (amount / 100).toFixed(2);
type Props = {
  actorId: string;
  bills: WarehouseBill[];
  enabled?: boolean;
  staff?: boolean;
};

function Bill({
  bill,
  actorId,
  enabled,
  staff,
}: Omit<Props, 'bills'> & { bill: WarehouseBill }) {
  const router = useRouter();
  const scope = useOwnedFormScope(actorId + ':' + bill.lotId);
  const [action, setAction] = useState<'accept' | 'decline' | 'credit' | null>(
    null,
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const amount = warehouseMoney(bill.amountPaisa);
  const pending = !bill.decision;
  const canCredit =
    bill.decision === 'warehouse.accept' && bill.creditedAt === null;
  const labels = {
    accept: 'I agree to pay ' + amount + ' once for this receipt.',
    decline: 'I decline this fee. No bill will be issued.',
    credit: 'Cancel this bill in full. Keep both records. No money will move.',
  };
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !action) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/warehouse-bills', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ACTOR_INTENT_HEADER]: actorId,
        },
        body: JSON.stringify({
          action,
          lotId: bill.lotId,
          amountPaisa: bill.amountPaisa,
          confirmed: form.has('confirmed'),
          ...(action === 'credit' ? { reason: form.get('reason') } : {}),
        }),
      });
      const result = (await response.json()) as {
        receipt?: unknown;
        error?: string;
      };
      if (!scope.isCurrent()) return;
      if (response.ok && result.receipt) router.refresh();
      else {
        setBusy(false);
        setError(result.error ?? 'Check your bill and try again.');
      }
    } catch {
      if (scope.isCurrent()) {
        setBusy(false);
        setError('Refresh to see whether your choice was saved.');
      }
    }
  }
  return (
    <article className="min-w-0 space-y-2 border-t py-3 [overflow-wrap:anywhere]">
      <h3 className="font-semibold">
        {bill.shop} · {bill.name} · {amount}
      </h3>
      <p>
        {bill.quantity} {bill.quantity === 1 ? 'pack' : 'packs'} · Receipt{' '}
        {bill.receipt} · {when.format(bill.since)} Nepal time
      </p>
      <p>
        {pending
          ? 'Waiting for the shop owner'
          : bill.decision === 'warehouse.accept'
            ? 'Bill issued'
            : 'Fee declined'}
        {bill.decidedAt !== null &&
          ' · ' + when.format(bill.decidedAt) + ' Nepal time'}
      </p>
      {bill.creditedAt !== null && (
        <p>
          Credited in full · {when.format(bill.creditedAt)} Nepal time
          {bill.creditedBy && ' · ' + bill.creditedBy}
        </p>
      )}
      {staff && canCredit && !action && (
        <button className={button} onClick={() => setAction('credit')}>
          Credit this bill
        </button>
      )}
      {!staff && pending && !action && (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              className={button}
              disabled={!enabled}
              onClick={() => setAction('accept')}
            >
              Review fee
            </button>
            <button className={button} onClick={() => setAction('decline')}>
              Decline fee
            </button>
          </div>
          {!enabled && <p>New bills are paused. You can still decline.</p>}
        </>
      )}
      {action && (staff ? canCredit : pending) && (
        <form data-form-id={staff ? 'staff.warehouse-credit':'seller.warehouse-fee'} onSubmit={save} className="space-y-2">
          {action === 'credit' && (
            <label className="block">
              Reason for credit
              <input
                className="block min-h-11 w-full rounded-lg border px-3"
                name="reason"
                minLength={4}
                maxLength={240}
                required
              />
            </label>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1 size-5 shrink-0"
              required
              name="confirmed"
            />
            {labels[action]}
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className={button}
              disabled={busy || (action === 'accept' && !enabled)}
            >
              {busy
                ? 'Saving…'
                : action === 'accept'
                  ? 'Accept and issue bill'
                  : action === 'decline'
                    ? 'Confirm decline'
                    : 'Confirm credit'}
            </button>
            <button
              type="button"
              disabled={busy}
              className={button}
              onClick={() => {
                setAction(null);
                setError('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </article>
  );
}

export function WarehouseBills({ bills, ...props }: Props) {
  if (!bills.length) return null;
  return (
    <section
      className="min-w-0 space-y-3 rounded-xl border bg-white p-4"
      id="warehouse-bills"
    >
      <h2 className="text-lg font-bold">Warehouse bills</h2>
      <p>
        The fee is for one receipt. Only the shop owner can accept it. No money
        comes out of earnings. A credit cancels a bill. Contact support if you
        already paid.
      </p>
      {bills.map((bill) => (
        <Bill
          key={[props.actorId, bill.lotId, bill.decision, bill.creditedAt].join(
            ':',
          )}
          {...props}
          bill={bill}
        />
      ))}
    </section>
  );
}
