'use client';

import { useRef, useState } from 'react';
import { askBeforeChange } from '@/components/ui/ask-before-change';
import {
  moneyInput,
  nprToPaisa,
  parseNepalDateTime,
  incentiveDate,
} from '@/lib/incentives/presentation';
import type {
  Fees,
  UpgradeFeePanel,
} from '@/lib/managed-commerce/upgrade-fees';

const price = (paisa: number) => (paisa ? 'NPR ' + moneyInput(paisa) : 'Free');
const summary = (fees: Fees) =>
  'Self-service ' +
  price(fees.self) +
  ' · staff help ' +
  price(fees.assisted) +
  ' · ' +
  fees.waivedShops.length +
  ' shops pay no fee';
const input =
  'mt-1 block min-h-11 w-full min-w-0 rounded-lg border bg-background p-2';
export function UpgradeFees({
  actor,
  initial,
  native = false,
}: {
  actor: string;
  initial: UpgradeFeePanel;
  native?: boolean;
}) {
  const attempt = useRef<{ fields: string; id: string } | null>(null);
  const [panel, setPanel] = useState(initial);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const { makers, policy, history } = panel;
  const { fees, planned } = policy;
  const unchanged = makers.filter((m) => m.open).length;
  const names = (ids: string[]) =>
    ids
      .map((id) => makers.find((m) => m.id === id)?.name ?? 'Former maker')
      .join(', ');
  async function save(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = data.get(name);
      return typeof value === 'string' ? value : '';
    };
    setBusy(true);
    setMessage('');
    try {
      const next: Fees = {
        self: nprToPaisa(text('self')),
        assisted: nprToPaisa(text('assisted')),
        waivedShops: data.getAll('waive').map(String),
      };
      const starts = data.get('starts')
        ? parseNepalDateTime(text('starts'))
        : null;
      const affected = makers.filter(
        (m) =>
          !m.open &&
          (['self', 'assisted'] as const).some(
            (path) =>
              (fees.waivedShops.includes(m.id) ? 0 : fees[path]) !==
              (next.waivedShops.includes(m.id) ? 0 : next[path]),
          ),
      ).length;
      const confirmation = [
        'Current fees · ' + summary(fees),
        'New fees · ' + summary(next),
        next.waivedShops.length
          ? 'Free for ' + names(next.waivedShops)
          : 'No shop waivers.',
        'Prices change for ' +
          affected +
          ' makers without an open request. ' +
          unchanged +
          ' open requests keep their fees.',
        starts
          ? 'Starts ' + incentiveDate(starts) + ' Nepal time.'
          : 'Starts now.',
        planned ? 'This replaces the planned change.' : '',
        native
          ? panel.ledgerReady
            ? 'Paid requests need approval, payment access and a verified bank credit before activation.'
            : 'A fee above zero puts approved requests on hold. Collection is unavailable. No money will move.'
          : 'Practice only. No money will move.',
      ]
        .filter(Boolean)
        .join('\n');
      if (
        !(await askBeforeChange(
          confirmation,
          native ? 'Save upgrade fees' : 'Save practice fees',
        ))
      )
        return;
      const payload = {
        fees: next,
        starts,
        currentStart: planned?.at ?? null,
        revision: policy.revision,
        reason: data.get('reason'),
      };
      const fields = JSON.stringify([actor, native, payload]);
      if (attempt.current?.fields !== fields)
        attempt.current = { fields, id: crypto.randomUUID() };
      const response = await fetch('/api/admin/upgrade-fees', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'x-hastabazaar-actor': actor,
          ...(native ? { 'x-hastabazaar-fees': 'registered' } : {}),
        },
        body: JSON.stringify({ ...payload, requestId: attempt.current.id }),
      });
      const result = (await response.json()) as {
        result?: UpgradeFeePanel;
        simulation?: boolean;
        error?: string;
      };
      if (
        !response.ok ||
        !result.result?.policy ||
        result.simulation !== !native
      )
        throw new Error(result.error ?? 'Refresh and check the fee history.');
      attempt.current = null;
      setPanel(result.result);
      setMessage(
        native
          ? starts
            ? 'Upgrade fees scheduled.'
            : 'Upgrade fees saved.'
          : starts
            ? 'Practice fees scheduled.'
            : 'Practice fees saved.',
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : 'Refresh and check your fees.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-w-0 max-w-3xl space-y-5 [overflow-wrap:anywhere]">
      {native ? (
        <p>
          Both paths start free. Existing applications keep the fee shown at
          submission.{' '}
          {panel.ledgerReady
            ? 'Paid requests need the payment switch, company bank account and a verified credit after approval. A separate Finance reviewer must check the credit.'
            : 'The upgrade payment ledger is unavailable. Only free or waived requests can switch. No money moves.'}
        </p>
      ) : (
        <>
          <p>
            Both paths start free. These sample fees apply only to new practice
            requests. A maker can try paying only after approval. No money
            moves.
          </p>
          <p lang="ne">
            अभ्यासका लागि मात्र हो। सुरुमा दुवै बाटो निःशुल्क छन्। नयाँ शुल्कले पठाइसकेका
            अनुरोध बदल्दैन।
          </p>
        </>
      )}
      <div className="space-y-2 rounded-xl border bg-card p-4">
        <h2 className="text-lg font-semibold">Current fees</h2>
        <p>{summary(fees)}</p>
        {fees.waivedShops.length > 0 && (
          <p>Free for {names(fees.waivedShops)}.</p>
        )}
        <p>
          {makers.length} active makers. {unchanged} open requests keep their
          original price, even after corrections.
        </p>
        {planned && (
          <p>
            Planned for {incentiveDate(planned.at)} Nepal time ·{' '}
            {summary(planned.fees)} {names(planned.fees.waivedShops)}. Saving
            again replaces this plan. Save the current fees with no date to
            cancel it.
          </p>
        )}
      </div>
      <form
        data-form-id="staff.upgrade-fees"
        key={policy.revision ?? 'defaults'}
        onSubmit={save}
        className="space-y-4"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="min-w-0">
            Self-service fee in NPR
            <input
              required
              className={input}
              name="self"
              inputMode="decimal"
              defaultValue={moneyInput(fees.self)}
            />
          </label>
          <label className="min-w-0">
            Staff help fee in NPR
            <input
              required
              className={input}
              name="assisted"
              inputMode="decimal"
              defaultValue={moneyInput(fees.assisted)}
            />
          </label>
        </div>
        <p>
          Enter 0 for free. A staff fee applies when the chosen helper sends a
          note or draft and the maker keeps help on.
        </p>
        <details className="rounded-lg border p-3">
          <summary className="cursor-pointer font-semibold">
            Waive both fees for chosen shops
          </summary>
          <div className="mt-2 max-h-72 overflow-auto">
            {makers.map((m) => (
              <label
                key={m.id}
                className="flex min-h-11 items-center gap-3 break-words"
              >
                <input
                  type="checkbox"
                  name="waive"
                  value={m.id}
                  defaultChecked={fees.waivedShops.includes(m.id)}
                />
                {m.name}
              </label>
            ))}
            {!makers.length && <p>No active makers yet.</p>}
          </div>
        </details>
        <label className="block">
          Start in Nepal time · leave blank for now
          <input className={input} name="starts" type="datetime-local" />
        </label>
        <label className="block">
          Reason for this change
          <input className={input} name="reason" required maxLength={300} />
        </label>
        <button
          disabled={busy}
          className="min-h-11 rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground disabled:opacity-60"
        >
          Review fees
        </button>
        {message && <output className="block">{message}</output>}
      </form>
      <details className="rounded-xl border p-4">
        <summary className="cursor-pointer font-semibold">
          Fee history · latest 40 changes
        </summary>
        <p className="mt-2">
          To undo a change, enter the old fees and save again.
        </p>
        {history.map((row) => {
          const next = row.after.planned?.fees ?? row.after.fees;
          return (
            <article className="mt-3 border-t pt-3" key={row.after.revision}>
              <p>
                {row.actor} · {incentiveDate(row.at)} Nepal time · {row.reason}
              </p>
              <p>
                Before · {summary(row.before.fees)}{' '}
                {names(row.before.fees.waivedShops)}
              </p>
              {row.before.planned && (
                <p>
                  Replaced plan · {incentiveDate(row.before.planned.at)} Nepal
                  time · {summary(row.before.planned.fees)}{' '}
                  {names(row.before.planned.fees.waivedShops)}
                </p>
              )}
              <p>
                {row.after.planned
                  ? 'From ' +
                    incentiveDate(row.after.planned.at) +
                    ' Nepal time'
                  : 'Saved'}{' '}
                · {summary(next)} {names(next.waivedShops)}
              </p>
            </article>
          );
        })}
        {!history.length && <p>No fee changes yet.</p>}
      </details>
    </div>
  );
}
