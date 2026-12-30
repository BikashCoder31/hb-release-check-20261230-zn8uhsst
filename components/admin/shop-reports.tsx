'use client';

import Link from 'next/link';
import { AdminPageTitle } from './page-help';
import { useState } from 'react';
import { taskTime } from '@/lib/admin/task-time';
import { sendJson } from '@/lib/http/client-request';
import {
  reviewOutcomes,
  shopConcerns,
} from '@/lib/sellers/shop-report-options';
import type { shopReportQueue } from '@/lib/sellers/shop-reports';

const link =
  'inline-flex min-h-11 items-center font-semibold underline underline-offset-4';
const openPath = '/admin/cases?view=shop-reports';
const historyPath = '/admin/cases?view=shop-history';

function CheckReport({ reportId, actor }: { reportId: string; actor: string }) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState('');
  async function check() {
    if (!outcome || busy) return;
    setBusy(true);
    setError('');
    try {
      await sendJson(
        '/api/admin/cases/shop-reports',
        'POST',
        { reportId, outcome },
        'Refresh to check the report.',
        actor,
      );
      setSaved(true);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Refresh to check the report.',
      );
    } finally {
      setBusy(false);
    }
  }
  if (saved)
    return (
      <output>
        Report closed.{' '}
        <Link href={historyPath} className={link}>
          See history
        </Link>
      </output>
    );
  return (
    <div className="space-y-2">
      <fieldset disabled={busy}>
        <legend className="font-semibold">What did you do?</legend>
        {Object.entries(reviewOutcomes).map(([key, value]) => (
          <label className="flex min-h-11 items-center gap-3" key={key}>
            <input
              type="radio"
              className="size-5 shrink-0"
              name={reportId}
              value={key}
              checked={key === outcome}
              onChange={() => setOutcome(key)}
            />
            {value}
          </label>
        ))}
      </fieldset>
      <p>
        Closing the report saves your choice in history. It leaves the shop as
        it is. Speak to the seller review team first if they need to act.
      </p>
      <button
        type="button"
        className="min-h-11 rounded-xl bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-60"
        disabled={!outcome || busy}
        onClick={() => void check()}
      >
        {busy ? 'Saving…' : 'Close report'}
      </button>
      {!outcome && <p>Choose what you did first.</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function ShopReports({
  actor,
  queue,
}: {
  actor: string;
  queue: Awaited<ReturnType<typeof shopReportQueue>>;
}) {
  const { rows, closed, page, more } = queue;
  const path = closed ? historyPath : openPath;
  return (
    <div className="max-w-3xl space-y-4">
      <AdminPageTitle>
        <h1 className="section-title">
          {closed ? 'Shop report history' : 'Shop reports'}
        </h1>
      </AdminPageTitle>
      <nav className="flex flex-wrap gap-x-5">
        <Link className={link} href="/admin/cases">
          Returns and complaints
        </Link>
        <Link className={link} href={closed ? openPath : historyPath}>
          {closed ? 'Open reports' : 'Shop report history'}
        </Link>
      </nav>
      {!rows.length && (
        <p>No {closed ? 'closed' : 'open'} reports for you on this page.</p>
      )}
      {rows.map((row) => (
        <article
          key={row.id}
          className="space-y-3 rounded-xl border bg-card p-4 text-sm wrap-anywhere"
        >
          <h2 className="font-semibold">{shopConcerns[row.reason]}</h2>
          <p>Reported {taskTime(row.reportedAt)}</p>
          <Link
            href={'/makers/' + encodeURIComponent(row.shopId)}
            target="_blank"
            rel="noopener noreferrer"
            className={link}
          >
            Visit {row.name || 'shop ' + row.shopId} in a new tab
          </Link>
          {row.outcome ? (
            <p>
              {reviewOutcomes[row.outcome]} · {taskTime(row.checkedAt!)}
            </p>
          ) : (
            <CheckReport reportId={row.id} actor={actor} />
          )}
        </article>
      ))}
      <div className="flex gap-6">
        {page > 1 && (
          <Link className={link} href={path + '&page=' + (page - 1)}>
            Previous
          </Link>
        )}
        {more && (
          <Link className={link} href={path + '&page=' + (page + 1)}>
            Next
          </Link>
        )}
      </div>
    </div>
  );
}
