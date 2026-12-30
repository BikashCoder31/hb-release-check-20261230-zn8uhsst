'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useOwnedFormScope } from '@/components/forms/use-owned-form-scope';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { HelpView } from '@/lib/orders/packing-help';

const actionText = {
  invite: 'Allow staff to start this order',
  revoke: 'Remove staff access',
  start: 'I started preparing these items',
};
const historyText = {
  invite: 'Allowed help',
  revoke: 'Removed access',
  start: 'Started work',
};
const time = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kathmandu',
  dateStyle: 'medium',
  timeStyle: 'short',
});
export function PackingHelp({
  view,
  actorId,
  orderId,
  shop,
}: {
  view: HelpView;
  actorId: string;
  orderId: string;
  shop?: string;
}) {
  const router = useRouter();
  const scope = useOwnedFormScope(
    JSON.stringify([actorId, orderId, view.sellerId, view.revision]),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const action = view.action;
  async function save() {
    if (!action || busy || !scope.isCurrent()) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await fetch('/api/orders/packing-help', {
        method: 'POST',
        cache: 'no-store',
        headers: {
          [ACTOR_INTENT_HEADER]: actorId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          action,
          orderId,
          sellerId: view.sellerId,
          revision: view.revision,
        }),
      });
      const body = (await result.json()) as { ok?: boolean; error?: string };
      if (!scope.isCurrent()) return;
      setMessage(
        body.ok
          ? 'Saved. Checking the order…'
          : (body.error ?? 'Check the history before trying again.'),
      );
      router.refresh();
    } catch {
      if (scope.isCurrent())
        setMessage('Refresh the order to check the latest history.');
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  }
  return (
    <details
      className="min-w-0 space-y-2 rounded-xl border bg-white p-3 text-sm [overflow-wrap:anywhere]"
      open={action === 'start' || action === 'revoke'}
    >
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">
        Staff help with packing{shop ? ' · ' + shop : ''}
      </summary>
      {action === 'invite' && (
        <p>
          For 12 hours, order staff can record that work has started on these
          items. You can remove access before they start. You still check the
          parcel, weigh it and mark it ready.
        </p>
      )}
      {action === 'start' && (
        <p>
          The seller asked for help. Confirm only when you begin work on every
          item below. The seller still needs to check the parcel and mark it
          ready.
        </p>
      )}
      {action === 'revoke' && (
        <p>
          Remove access to stop staff from starting work. A change to the order
          or settings may already block their access.
        </p>
      )}
      {view.expires !== null && (
        <p>Permission ends by {time.format(view.expires)} Nepal time.</p>
      )}
      {view.lines.length > 0 && (
        <ul>
          {view.lines.map((line, i) => (
            <li key={i}>
              {line.name} × {line.quantity}
            </li>
          ))}
        </ul>
      )}
      {action && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="min-h-11 rounded-lg border px-3 font-semibold"
        >
          {actionText[action]}
        </button>
      )}
      {message && <output className="block">{message}</output>}
      {view.history.length > 0 && (
        <>
          <p className="font-semibold">Recent history · Nepal time</p>
          <ol className="space-y-1">
            {view.history.map((event, i) => (
              <li key={i}>
                {historyText[event.action]} · {event.actor} ·{' '}
                {time.format(event.at)}
              </li>
            ))}
          </ol>
        </>
      )}
    </details>
  );
}
