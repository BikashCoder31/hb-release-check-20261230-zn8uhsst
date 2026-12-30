'use client';

import { useState } from 'react';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import type { HolidayState } from '@/lib/sellers/holiday-mode';

type Props = { sellerId: string; actorId: string; canPause: boolean; state: HolidayState };

export function ShopHoliday({ sellerId, actorId, canPause, state: initial }: Props) {
  const [state, setState] = useState(initial);
  const [confirming, confirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { paused, revision, changedAt } = state;
  const blocked = !paused && !canPause;

  async function save() {
    if (saving || blocked) return;
    if (!confirming) { confirm(true); return; }
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/seller/holiday', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', [ACTOR_INTENT_HEADER]: actorId },
        body: JSON.stringify({ sellerId, revision, paused: !paused }),
      });
      const result = await response.json() as { error?: string; state?: HolidayState };
      if (!response.ok && result.error) { setError(result.error); return; }
      if (!response.ok || !result.state || result.state.paused !== !paused) throw new Error();
      setState(result.state);
      confirm(false);
    } catch {
      setError('We could not check your shop. Refresh to see if your change was saved.');
    } finally { setSaving(false); }
  }

  return <section aria-labelledby="holiday-heading" className="mt-5 rounded-xl border bg-white p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 id="holiday-heading" className="font-semibold">Holiday Mode</h2>
      <output className="block text-sm font-semibold">{paused ? 'New orders paused' : 'Holiday Mode is off'}</output>
    </div>
    <p className="mt-2 text-sm leading-6" id="holiday-impact">{paused
      ? 'People can see your shop and save items. End your break when you are ready. The usual shop and stock checks still apply.'
      : 'Pause new orders now until you end your break. People can still see your shop and save items.'}
      {' '}Keep looking after existing orders and returns.
    </p>
    {changedAt !== null && <p className="mt-1 text-sm text-muted-foreground">
      Last changed {new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kathmandu' }).format(changedAt)} (Nepal time)
    </p>}
    {blocked && <p id="holiday-block" className="mt-2 text-sm">The marketplace has turned off new breaks for this shop.</p>}
    {confirming && <p className="mt-3 font-semibold" id="holiday-confirm">
      {paused ? 'End your break now?' : 'Pause new orders now?'}
    </p>}
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={saving || blocked} onClick={save}
        aria-describedby={blocked ? 'holiday-block' : confirming ? 'holiday-confirm holiday-impact' : 'holiday-impact'}
        className="min-h-11 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">
        {saving ? 'Saving…' : confirming ? (paused ? 'Yes, end my break' : 'Yes, pause orders') :
          paused ? 'End my break' : 'Pause new orders'}
      </button>
      {confirming && <button type="button" disabled={saving} className="min-h-11 rounded-lg border px-4 text-sm font-semibold"
        onClick={() => { confirm(false); setError(''); }}>Cancel</button>}
    </div>
    {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
  </section>;
}
