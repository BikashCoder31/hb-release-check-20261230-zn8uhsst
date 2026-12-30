'use client';

import Link from 'next/link';
import { useState, type SubmitEvent } from 'react';
import type { ProofInventory } from '@/lib/sellers/proof-maintenance';

type Row = ProofInventory['rows'][number];
const labels = {
  check: 'Test recovery',
  protect: 'Request a copy',
  recoverOriginal: 'Use retained original',
  recoverPrevious: 'Use previous copy',
  approve: 'Approve and switch',
  cancel: 'Cancel request',
};
type Choice = keyof typeof labels;
const descriptions = {
  check: 'Test every key with sample data. This opens no seller files.',
  protect:
    'Check the current file and keys. Another Super Admin must approve the new copy within 30 minutes.',
  recoverOriginal:
    'Check the first file against the saved record. Another Super Admin must approve a new protected copy.',
  recoverPrevious:
    'Check the earlier protected copy against the saved record. Another Super Admin must approve a new protected copy.',
  approve:
    'Make a new copy with the current key. We will switch readers to it only after both sets of keys open it. Older files will stay in storage.',
  cancel: 'Close this request. The file in use will stay the same.',
};
const source = {
  protect: 'file in use',
  recoverOriginal: 'retained original',
  recoverPrevious: 'previous protected copy',
};
const setupHelp = {
  current:
    'Ask the server owner to set up the current keys and keep every older key.',
  backup: 'Ask the server owner to restore a separate backup of all the keys.',
  mismatch:
    'The restored keys do not match. Ask the server owner to check the current key and every older key.',
  media:
    'Private storage is unavailable. Ask the server owner to check the storage connection.',
};
const button =
  'min-h-11 rounded-lg border border-[#d7cbbb] bg-white px-4 py-2 text-sm font-semibold disabled:opacity-60';
const primary =
  'min-h-11 rounded-lg bg-[#a8232e] px-5 py-2 text-sm font-semibold text-white disabled:opacity-60';
const time = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', {
    timeZone: 'Asia/Kathmandu',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

function Confirmation({
  action,
  row,
  actor,
  revision,
  onClose,
}: {
  action: Choice;
  row?: Row;
  actor: string;
  revision: string | null;
  onClose: () => void;
}) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    form.reset();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/admin/proof-maintenance', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hastabazaar-Actor': actor,
        },
        body: JSON.stringify({
          action,
          documentId: row?.id ?? '',
          proposal: row?.proposal ?? null,
          requestId,
          controlRevision: revision,
          password: fields.get('password'),
          confirmed: fields.has('confirmed'),
        }),
      });
      const result = (await response.json()) as {
        error?: string;
        saved?: boolean;
      };
      if (response.ok && result.saved) {
        window.location.reload();
        return;
      }
      setError(result.error || 'Refresh and check the latest action.');
    } catch {
      setError('Refresh and check the history before trying again.');
    }
    setBusy(false);
  }
  return (
    <form
      method="post"
      action="/api/admin/proof-maintenance"
      data-form-id="system.proof-maintenance"
      onSubmit={submit}
      className="mt-3 grid max-w-xl gap-3 rounded-xl bg-[#faf5ec] p-4"
    >
      <h3 className="font-semibold">{labels[action]}</h3>
      <p>{descriptions[action]}</p>
      <label className="grid gap-1">
        Your current password
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          maxLength={1024}
          required
          className="min-h-11 min-w-0 rounded-lg border bg-white px-3 text-base"
        />
      </label>
      <label className="flex items-center gap-2">
        <input
          name="confirmed"
          type="checkbox"
          required
          className="size-5 shrink-0"
        />
        I understand what will change.
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy}>
          {busy ? 'Checking…' : labels[action]}
        </button>
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={onClose}
        >
          Go back
        </button>
      </div>
    </form>
  );
}

function Actions({
  actor,
  info,
  row,
}: {
  actor: string;
  info: ProofInventory;
  row?: Row;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  if (row && !row.valid)
    return (
      <p>This file needs a storage review. Ask the server owner for help.</p>
    );
  if (!info.enabled && !row?.pending) return null;
  if (choice)
    return (
      <Confirmation
        actor={actor}
        row={row}
        revision={info.revision}
        action={choice}
        onClose={() => setChoice(null)}
      />
    );
  const pick = (name: Choice) => (
    <button type="button" className={button} onClick={() => setChoice(name)}>
      {labels[name]}
    </button>
  );
  if (row?.pending)
    return (
      <div className="grid gap-2">
        <p>The request uses the {source[row.pending.mode]}.</p>
        <p>
          {!info.enabled
            ? 'Copies are paused. You can still cancel this request.'
            : row.pending.stale
              ? 'This request is out of date. Cancel it to start again.'
              : !info.configured || !info.reviewer
                ? 'Check the keys and staff access above before approval.'
                : row.pending.own
                  ? 'Another Super Admin must review your request.'
                  : 'Check the source and approve before the time below.'}
        </p>
        {info.enabled && !row.pending.stale && (
          <p>Expires {time(row.pending.until)} in Nepal</p>
        )}
        <div className="flex flex-wrap gap-2">
          {info.enabled &&
            !row.pending.own &&
            !row.pending.stale &&
            info.reviewer &&
            info.configured &&
            pick('approve')}
          {pick('cancel')}
        </div>
      </div>
    );
  if (!info.configured) return null;
  if (!row) return pick('check');
  if (!info.reviewer) return null;
  return (
    <div className="flex flex-wrap items-start gap-3">
      {pick('protect')}
      {row.original && (
        <details>
          <summary className="cursor-pointer py-3 font-semibold underline">
            Recover an older file
          </summary>
          <div className="flex flex-wrap gap-2">
            {pick('recoverOriginal')}
            {row.previous && pick('recoverPrevious')}
          </div>
        </details>
      )}
    </div>
  );
}

function LocalPractice({ actor }: { actor: string }) {
  const [state, setState] = useState<'ready' | 'busy' | 'passed' | 'failed'>(
    'ready',
  );
  async function start() {
    if (state === 'busy') return;
    setState('busy');
    try {
      const result = await fetch('/api/admin/proof-maintenance', {
        cache: 'no-store',
        headers: { 'X-Hastabazaar-Actor': actor },
      });
      const data = (await result.json()) as { practicePassed?: boolean };
      setState(result.ok && data.practicePassed === true ? 'passed' : 'failed');
    } catch {
      setState('failed');
    }
  }
  return (
    <section className="grid justify-items-start gap-3 rounded-2xl border border-[#dfd5c8] bg-[#faf5ec] p-4 sm:p-6">
      <h2 className="text-lg font-semibold">Practice with a sample document</h2>
      <p>
        This local test uses a made-up file and temporary keys. It saves nothing
        and cannot check your own backup or turn on copies.
      </p>
      <button
        type="button"
        className={button}
        disabled={state === 'busy'}
        onClick={start}
      >
        {state === 'busy' ? 'Checking the sample…' : 'Practice recovery'}
      </button>
      <output aria-live="polite">
        {state === 'passed' && (
          <span>
            Practice passed. We encrypted the file, changed keys and restored
            the file and its details. The checks blocked a missing key and a
            damaged copy. Your own keys still need a separate test.
          </span>
        )}
        {state === 'failed' && (
          <span>
            Practice stopped. Reopen this page as a Super Admin in the local
            preview and try again.
          </span>
        )}
      </output>
    </section>
  );
}

export function ProofMaintenance({
  actor,
  info,
  localPractice = false,
}: {
  actor: string;
  info: ProofInventory;
  localPractice?: boolean;
}) {
  return (
    <div className="grid min-w-0 max-w-4xl gap-6 text-sm leading-relaxed [overflow-wrap:anywhere]">
      {localPractice && <LocalPractice actor={actor} />}
      <section className="grid justify-items-start gap-3 rounded-2xl border border-[#dfd5c8] bg-white p-4 sm:p-6">
        <h2 className="text-lg font-semibold">Check recovery</h2>
        <p>
          Use sample data to test the saved keys. Only the server owner can
          supply keys. Never paste them here.
        </p>
        {info.setup.issue ? (
          <p className="rounded-lg bg-amber-50 p-3">
            {setupHelp[info.setup.issue]}
          </p>
        ) : info.setup.retained === 0 ? (
          <p>
            The current key matches the restored key. Neither set has older
            keys.
          </p>
        ) : (
          <p>
            The current key and {info.setup.retained} older{' '}
            {info.setup.retained === 1 ? 'key' : 'keys'} match the restored set.
          </p>
        )}
        {info.setup.lastPassedAt !== null && (
          <p>Last successful test · {time(info.setup.lastPassedAt)} in Nepal</p>
        )}
        {info.setup.verified ? (
          <p>The saved sample still opens with these keys.</p>
        ) : (
          info.configured && <p>Run a fresh test to check this set of keys.</p>
        )}
        {info.configured && (
          <p>
            A sample cannot tell if a key is missing from both sets. We check
            earlier files for missing keys before a copy.
          </p>
        )}
        {!info.reviewer && (
          <p className="rounded-lg bg-amber-50 p-3">
            A second active Super Admin is needed to approve a copy. Ask the
            account owner to check staff access.
          </p>
        )}
        {!info.enabled ? (
          <p>
            Checks and copies are paused. A Super Admin can turn on “Protect
            older documents” in the{' '}
            <Link className="underline" href="/admin/control-centre?view=setup">
              Control Centre
            </Link>
            .
          </p>
        ) : null}
        <Actions
          key={[info.revision, info.enabled, info.configured].join(':')}
          actor={actor}
          info={info}
        />
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg font-semibold">
          Submitted documents ({info.total})
        </h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['Older files in use', info.older],
            ['Protected files in use', info.protected],
            ['Need a storage review', info.review],
            ['Open requests', info.pending],
          ].map(([label, value]) => (
            <div key={label} className="border-t border-[#dfd5c8] pt-2">
              <dt>{label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <p>
          {info.older} still {info.older === 1 ? 'uses' : 'use'} the original
          without added encryption. Counts come from saved records. We check
          each file before copying it.
        </p>
        {info.retainedPlain > 0 && (
          <p className="rounded-lg bg-amber-50 p-3">
            Originals kept without encryption · {info.retainedPlain}. This
            includes any still in use. Switching to a copy leaves the original
            in private storage.
          </p>
        )}
        {info.pending > 0 && (
          <p>Open requests come first, including any that have expired.</p>
        )}
        {info.enabled && info.configured && info.reviewer && (
          <p>Request a new copy to use the latest key.</p>
        )}
        <ul className="divide-y divide-[#dfd5c8]">
          {info.rows.map((row) => (
            <li
              key={[
                row.id,
                row.proposal,
                info.revision,
                info.enabled,
                info.configured,
                info.reviewer,
                row.pending?.stale,
              ].join(':')}
              className="grid min-w-0 gap-2 py-4"
            >
              <h3 className="font-semibold">
                Document …{row.id.replace(/-hbproof1$/, '').slice(-12)} ·{' '}
                {!row.valid
                  ? 'Needs storage review'
                  : row.protected
                    ? 'Protected'
                    : 'Older file'}
              </h3>
              <p>Submitted {time(row.at)} in Nepal</p>
              <Actions actor={actor} info={info} row={row} />
            </li>
          ))}
        </ul>
        {info.pages > 1 && (
          <nav
            aria-label="Document pages"
            className="flex flex-wrap items-center gap-3"
          >
            {info.page > 1 && (
              <Link
                className={button}
                href={'/admin/proof-maintenance?page=' + (info.page - 1)}
              >
                Previous
              </Link>
            )}
            Page {info.page} of {info.pages}
            {info.page < info.pages && (
              <Link
                className={button}
                href={'/admin/proof-maintenance?page=' + (info.page + 1)}
              >
                Next
              </Link>
            )}
          </nav>
        )}
      </section>
      <section className="grid gap-2">
        <h2 className="text-lg font-semibold">Recent checks and changes</h2>
        {!info.history.length && <p>No checks yet.</p>}
        <ol>
          {info.history.map((item, i) => (
            <li key={i} className="py-1">
              {item.title} ·{' '}
              {item.document && 'Document …' + item.document + ' · '}
              {item.own ? 'You' : 'Another Super Admin'} · {time(item.at)} in
              Nepal
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
