'use client';

import { useState, type SyntheticEvent } from 'react';
import { sellerTaskTimestamp } from '@/lib/seller/task-presentation';
import type { UpgradeReview } from '@/lib/managed-commerce/upgrade-review';
import type { UpgradeReport } from '@/lib/managed-commerce/upgrade-assessment';

const titles = {
  request: 'Waiting for a Super Admin',
  cancel: 'Maker cancelled the check',
  correct: 'Super Admin asked for changes',
  report: 'Super Admin sent the report',
  confirm: 'Super Admin confirmed the checks',
};
function Findings({ report }: { report: UpgradeReport }) {
  const { impact, issues } = report;
  return (
    <div className="space-y-2">
      {issues.length ? (
        <>
          <p className="font-semibold">What still needs work</p>
          <ul className="list-disc space-y-1 pl-5">
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>
          The saved records passed these checks. A Super Admin still needs to
          check the right to act for the business.
        </p>
      )}
      <details>
        <summary className="cursor-pointer underline">
          Orders, payments and listings checked
        </summary>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          <dt>Live order items</dt>
          <dd>{impact.liveLines}</dd>
          <dt>Practice order items</dt>
          <dd>{impact.sampleLines}</dd>
          <dt>Items with missing records</dt>
          <dd>{impact.missingHistory}</dd>
          <dt>Open order items</dt>
          <dd>{impact.openOrders}</dd>
          <dt>Items with open cases</dt>
          <dd>{impact.casesOpen}</dd>
          <dt>Earnings to check</dt>
          <dd>{impact.earnings}</dd>
          <dt>Transfers to check</dt>
          <dd>{impact.payouts}</dd>
          <dt>Supply agreements to check</dt>
          <dd>{impact.supplies}</dd>
          <dt>Approved or published listings</dt>
          <dd>{impact.listings}</dd>
          <dt>Cart items to recheck</dt>
          <dd>{impact.cartLines}</dd>
        </dl>
      </details>
    </div>
  );
}

const button =
  'min-h-11 rounded-lg border px-4 py-2 font-semibold disabled:opacity-60';
export function UpgradeCheck({
  initial,
  actor,
  sellerId,
  staff = false,
}: {
  initial: UpgradeReview;
  actor: string;
  sellerId: string;
  staff?: boolean;
}) {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const recent = view.history[0];
  const waiting = recent?.action === 'request',
    correction = recent?.action === 'correct';
  const changed =
    recent && recent.report.fingerprint !== view.report.fingerprint;
  const canConfirm =
    waiting &&
    !changed &&
    !view.report.issues.length &&
    recent.basis === view.report.authority;
  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const submitter = (event.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null;
    const action = submitter?.value;
    if (!action) return;
    const data = new FormData(event.currentTarget);
    const body = {
      action,
      requestId: crypto.randomUUID(),
      revision: view.revision,
      fingerprint: view.report.fingerprint,
      ...(staff
        ? { note: data.get('note'), checked: data.has('checked') }
        : action === 'request'
          ? { basis: data.get('basis'), consent: data.has('consent') }
          : {}),
    };
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const path = staff
        ? '/api/admin/managed-program/' +
          encodeURIComponent(sellerId) +
          '/readiness'
        : '/api/seller-applications/transition/readiness';
      const response = await fetch(path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'x-hastabazaar-shop': sellerId,
          'x-hastabazaar-actor': actor,
        },
        body: JSON.stringify(body),
      });
      const result = (await response.json()) as {
        ok?: boolean;
        simulation?: boolean;
        result?: UpgradeReview;
        error?: string;
      };
      if (!response.ok)
        throw new Error(result.error ?? 'Reload to check what was saved.');
      if (
        !result.ok ||
        !result.result ||
        result.simulation !== view.simulation ||
        result.result.history[0]?.action !== action
      )
        throw new Error('Reload to check the latest report.');
      setView(result.result);
      setMessage('Saved. Your shop and payments stay the same.');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Reload to check what was saved.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      id="upgrade-check"
      className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      <h3 className="font-heading text-xl">Registered seller check</h3>
      {view.simulation && (
        <p className="font-semibold">
          Practice check only. Use sample details.
        </p>
      )}
      <p>
        This free check uses saved records. It cannot switch the shop or take a
        payment. A switch needs a separate request and a new seller agreement.
      </p>
      <p>
        The login, shop link, reviews, stock and drafts stay the same. Past
        orders keep their original invoices and payment terms.
      </p>
      {recent && (
        <div className="rounded-lg bg-muted p-3">
          <p className="font-semibold">{titles[recent.action]}</p>
          <p>
            {recent.basis === 'owner'
              ? 'Same owner'
              : 'Business representative'}{' '}
            · {sellerTaskTimestamp(recent.at)} Nepal time
          </p>
          {recent.note && <p>{recent.note}</p>}
          {recent.basis !== view.report.authority && (
            <p>
              The chosen role does not match the shop record. The maker and
              staff need to check who can act for the business.
            </p>
          )}
          {changed && (
            <p>Records have changed since then. Read the new checks below.</p>
          )}
        </div>
      )}
      <Findings report={view.report} />
      {!view.open && (
        <p>
          New checks are paused. You can still finish an open check and read
          past reports.
        </p>
      )}
      {!staff && ((view.open && !waiting) || waiting || correction) && (
        <form
          data-form-id="seller.upgrade-review"
          onSubmit={submit}
          key={view.revision}
          className="space-y-3"
        >
          {!waiting && (
            <>
              <label className="block">
                Who are you?
                <select
                  name="basis"
                  className="mt-1 block w-full rounded-lg border bg-background p-2"
                  required
                  defaultValue={recent?.basis ?? ''}
                >
                  <option value="">Choose your role</option>
                  <option value="owner">I own this business</option>
                  <option value="business">I can act for this business</option>
                </select>
              </label>
              <label className="flex items-start gap-2">
                <input
                  className="mt-1"
                  type="checkbox"
                  name="consent"
                  required
                />
                I can act for this business. I ask a Super Admin to check my
                saved proof and shop records.
              </label>
              <button
                className={button + ' bg-primary text-primary-foreground'}
                disabled={busy}
                type="submit"
                value="request"
              >
                {correction
                  ? 'Send changes for another check'
                  : 'Ask for a check'}
              </button>
            </>
          )}
          {(waiting || correction) && (
            <button
              className={button}
              disabled={busy}
              type="submit"
              formNoValidate
              value="cancel"
            >
              Cancel this check
            </button>
          )}
        </form>
      )}
      {staff && waiting && (
        <form
          data-form-id="staff.upgrade-review"
          onSubmit={submit}
          className="space-y-3"
        >
          <label className="block">
            What should the maker do next?
            <textarea
              required
              name="note"
              minLength={8}
              maxLength={500}
              rows={3}
              className="mt-1 block w-full rounded-lg border p-2"
              aria-describedby="upgrade-note-help"
            />
          </label>
          <p id="upgrade-note-help">
            The maker will see this note. Leave out private numbers.
          </p>
          <label className="flex items-start gap-2">
            <input className="mt-1" type="checkbox" name="checked" required />
            {canConfirm
              ? 'I checked the private proof, the right to act for this business and the receiving account.'
              : 'I reviewed the saved records and the work still needed.'}
          </label>
          {!canConfirm && (
            <p>
              Confirmation needs current proof, a matching role and no open
              issues. Send the findings or ask for changes.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              className={button + ' bg-primary text-primary-foreground'}
              disabled={busy}
              type="submit"
              value={canConfirm ? 'confirm' : 'report'}
            >
              {canConfirm
                ? 'Confirm this check'
                : 'Send report and close check'}
            </button>
            <button
              className={button}
              disabled={busy}
              type="submit"
              value="correct"
            >
              Ask for changes
            </button>
          </div>
        </form>
      )}
      {message && <output>{message}</output>}
      {error && (
        <p role="alert">
          {error}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => window.location.reload()}
          >
            Reload check
          </button>
        </p>
      )}
      {view.history.length > 0 && (
        <details>
          <summary className="cursor-pointer underline">Check history</summary>
          <p>Latest 25 steps in Nepal time</p>
          {view.history.map((step) => (
            <details key={step.at} className="mt-2 rounded-lg border p-2">
              <summary className="cursor-pointer">
                {titles[step.action]} · {sellerTaskTimestamp(step.at)}
              </summary>
              <p>
                {step.basis === 'owner'
                  ? 'Same owner'
                  : 'Business representative'}
              </p>
              {step.note && <p>{step.note}</p>}
              <Findings report={step.report} />
            </details>
          ))}
        </details>
      )}
    </section>
  );
}
