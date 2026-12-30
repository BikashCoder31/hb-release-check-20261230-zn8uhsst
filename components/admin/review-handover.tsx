'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { reviewHandoverDesk } from '@/lib/workflows/review-tasks';
import {
  postReviewTaskAssignment,
  type ReviewTaskAssignment,
} from './review-task-assignment';

type Handover = NonNullable<
  Awaited<ReturnType<typeof reviewHandoverDesk>>['form']
>;
type Props = { actorId: string; form: Handover };
const field =
  'block mt-1 min-h-11 w-full min-w-0 rounded-lg border bg-background p-2 text-base';
const primary =
  'rounded-lg bg-primary px-4 py-2 min-h-11 font-semibold text-primary-foreground disabled:opacity-60';

export function ReviewHandover(props: Props) {
  return <HandoverForm key={JSON.stringify(props)} {...props} />;
}

function HandoverForm({ actorId, form }: Props) {
  const router = useRouter();
  const [ownerId, setOwner] = useState(''),
    [reason, setReason] = useState(''),
    [nextStep, setStep] = useState('');
  const [search, setSearch] = useState(form.query);
  const [pending, setPending] = useState<ReviewTaskAssignment | null>(null);
  const [busy, setBusy] = useState(false),
    [retry, setRetry] = useState(false),
    [error, setError] = useState('');
  const lock = useRef(false);
  const selected = form.options.find((option) => option.id === ownerId);
  const ready =
    !!selected && reason.trim().length >= 10 && nextStep.trim().length >= 10;
  function find() {
    const url = new URL(window.location.href);
    if (search.trim()) url.searchParams.set('name', search.trim());
    else url.searchParams.delete('name');
    router.push(url.pathname + url.search);
  }
  async function confirm() {
    if (lock.current || !pending || !selected) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await postReviewTaskAssignment(actorId, pending);
      if (response.status === 200 && response.result?.ok === true) {
        router.refresh();
        return;
      }
      if (response.status >= 500 || response.ok) throw new Error();
      setError(
        typeof response.result?.error === 'string'
          ? response.result.error
          : 'Check the task before trying again.',
      );
      if (!retry) setPending(null);
    } catch {
      setRetry(true);
      setError(
        'We could not check the result. Retry the same handover or refresh to see the current owner.',
      );
    }
    setBusy(false);
    lock.current = false;
  }
  return (
    <section
      aria-label="Task handover"
      className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      <h2 className="text-lg font-semibold">Hand work to a teammate</h2>
      {pending ? (
        <div className="space-y-3">
          <p>
            <strong>{selected?.name}</strong> will take this task. The due date
            and access stay the same.
          </p>
          <p>
            <strong>Reason</strong>
            <br />
            {reason}
          </p>
          <p>
            <strong>Next step</strong>
            <br />
            {nextStep}
          </p>
          <p>
            Staff who can open the task can read this note. The new owner will
            get an assignment notice.
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <button
              type="button"
              className={primary}
              disabled={busy}
              onClick={() => void confirm()}
            >
              {retry ? 'Retry the same handover' : 'Confirm handover'}
            </button>
            {!retry ? (
              <button
                type="button"
                className="min-h-11 underline"
                disabled={busy}
                onClick={() => setPending(null)}
              >
                Edit again
              </button>
            ) : null}
          </div>
          {busy ? <output>Saving…</output> : null}
        </div>
      ) : (
        <>
          <p>
            Choose someone available who can already open this task. This keeps
            the original checks and due date.
          </p>
          {form.more || form.query ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1 basis-52">
                Find a teammate by name
                <input
                  className={field}
                  value={search}
                  maxLength={80}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      find();
                    }
                  }}
                />
              </label>
              <button
                className="min-h-11 underline"
                type="button"
                onClick={find}
              >
                Find teammate
              </button>
            </div>
          ) : null}
          {form.options.length ? (
            <form
              data-form-id="staff.review-handover"
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (!ready) return;
                setError('');
                setPending({
                  taskId: form.taskId,
                  expectedRevision: form.revision,
                  ownerId,
                  reason: reason.trim(),
                  nextStep: nextStep.trim(),
                  requestId: crypto.randomUUID(),
                });
              }}
            >
              <label className="block">
                Who will take this task?
                <select
                  className={field}
                  value={ownerId}
                  required
                  onChange={(event) => setOwner(event.target.value)}
                >
                  <option value="">Choose a teammate</option>
                  {form.options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Why are you handing it over?
                <input
                  className={field}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  required
                  minLength={10}
                  maxLength={1000}
                />
              </label>
              <label className="block">
                What should they do next?
                <input
                  className={field}
                  value={nextStep}
                  onChange={(event) => setStep(event.target.value)}
                  required
                  minLength={10}
                  maxLength={400}
                />
              </label>
              <p>
                Leave out private details. Keep customer information in the
                original record.
              </p>
              <button className={primary} disabled={!ready} type="submit">
                Review handover
              </button>
              {!ready ? (
                <p>
                  Choose a teammate and add at least 10 characters in each
                  answer.
                </p>
              ) : null}
            </form>
          ) : (
            <p>
              No other available teammate was found. Check the team schedule or
              ask a Super Admin.
            </p>
          )}
        </>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
