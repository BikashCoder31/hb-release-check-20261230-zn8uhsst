'use client';

import { Check, CircleHelp, LockKeyhole, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { healthStatusLabels, healthTimestamp, type HealthCheck, type ManualCheckRun } from './check-model';

const appearance = {
  working: { icon: Check, ink: 'text-[#286747]', badge: 'bg-[#deebe1] text-[#286747]', banner: 'bg-[#deebe1]' },
  unchecked: { icon: CircleHelp, ink: 'text-[#675b4e]', badge: 'bg-[#ebe2d1] text-[#46536f]', banner: 'bg-[#e2e8f3]' },
  attention: { icon: TriangleAlert, ink: 'text-[#80520a]', badge: 'bg-[#f5e7c5] text-[#80520a]', banner: 'bg-[#f5e7c5]' },
  off: { icon: LockKeyhole, ink: 'text-[#675b4e]', badge: 'bg-[#ebe2d1] text-[#46536f]', banner: 'bg-[#ebe2d1]' },
} as const;

const detailLink = 'section-link inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4';

export function SystemHealthChecks({ actorId, initial, side, hostedStaging, filesHref, emailHref }: {
  actorId: string;
  initial: HealthCheck[];
  side: React.ReactNode;
  hostedStaging: boolean;
  filesHref: string;
  emailHref?: string;
}) {
  const [manual, setManual] = useState<ManualCheckRun | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);

  async function runChecks() {
    if (activeRequest.current) return;
    const request = new AbortController();
    activeRequest.current = request;
    setRunning(true);
    setError('');
    try {
      const response = await fetch('/admin/system-health/checks', {
        cache: 'no-store',
        headers: { 'X-Hastabazaar-Actor': actorId },
        signal: request.signal,
      });
      if (!response.ok) throw new Error('Health checks are unavailable');
      const run = await response.json() as ManualCheckRun;
      if (!request.signal.aborted) setManual(run);
    } catch {
      if (!request.signal.aborted) {
        setManual(null);
        setError('The checks could not be completed. Refresh the page or try again.');
      }
    } finally {
      if (!request.signal.aborted) setRunning(false);
      activeRequest.current = null;
    }
  }

  const checks = manual?.checks ?? initial;
  const unchecked = checks.filter(check => check.status === 'unchecked').length;
  const attention = checks.filter(check => check.status === 'attention').length;
  const unverifiedAutomation = checks.some(check =>
    (check.id === 'sender' || check.id === 'reminders') && check.status === 'unchecked');
  const summaryStatus = error || attention ? 'attention' : unchecked ? 'unchecked' : 'working';
  const SummaryIcon = appearance[summaryStatus].icon;

  return <>
    <div className={`grid min-w-0 grid-cols-[18px_minmax(0,1fr)] items-start gap-3 rounded-xl px-4 py-3.5 sm:grid-cols-[18px_minmax(0,1fr)_auto] ${appearance[summaryStatus].banner}`}>
      <SummaryIcon className={`mt-0.5 size-[18px] shrink-0 ${appearance[summaryStatus].ink}`} aria-hidden="true" />
      <output className="block min-w-0 text-sm text-[#293b60]" aria-live="polite">
        {error ? <span className="block">{error}</span> : <span className="block">
          {unchecked ? <strong className="text-[#14213d]">{unchecked} {unchecked === 1 ? 'check is' : 'checks are'} unverified. </strong> : null}
          {attention ? <strong className="text-[#14213d]">{attention} {attention === 1 ? 'check needs' : 'checks need'} attention. </strong> : null}
          {!unchecked && !attention ? <strong className="text-[#14213d]">Everything checked is working.</strong> : null}
        </span>}
        <span id="system-checks-scope" className="mt-1 block">This checks the website, database and waiting order emails. Other checks use saved results. No email is sent.</span>
        {manual ? <span className="mt-1 block text-xs">Checked {healthTimestamp(manual.checkedAt)} Nepal time. Manual results stay on this page.</span> : null}
      </output>
      <button
        type="button"
        className="admin-button admin-primary col-span-2 min-h-11 disabled:opacity-70 sm:col-span-1"
        aria-describedby="system-checks-scope"
        disabled={running}
        onClick={() => void runChecks()}
      >
        {running ? 'Running…' : 'Run all checks'}
      </button>
    </div>
    <div className="grid min-w-0 gap-[18px] lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:items-start">
      <section aria-labelledby="system-checks-heading" aria-busy={running} className="min-w-0 rounded-[15px] border bg-card">
        <h2 id="system-checks-heading" className="px-[18px] py-3.5 font-bold">Checks</h2>
        <ul>
          {checks.map(check => {
            const style = appearance[check.status];
            const Icon = style.icon;
            return <li
              key={check.id}
              data-health-check={check.id}
              data-health-status={check.status}
              className="grid min-h-[71px] min-w-0 grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-t px-[18px] py-3.5 sm:gap-x-3.5"
            >
              <Icon className={`size-[18px] shrink-0 ${style.ink}`} aria-hidden="true" />
              <h3 className="font-bold wrap-anywhere">{check.label}</h3>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${style.badge}`}>
                {healthStatusLabels[check.status]}
              </span>
              <div className="col-span-2 col-start-2 min-w-0">
                <p className="text-[13px] text-[#46536f]">{check.note}</p>
                {check.id === 'order-mail' && unverifiedAutomation ? <p className="mt-1 text-[13px] text-[#46536f]">
                  {hostedStaging
                    ? 'The staging email job does not save sender or reminder checks here. Ask the hosting team to check its last run in cPanel.'
                    : 'Ask the site team to review the email and reminder schedule.'}
                </p> : null}
                {check.id === 'order-mail' && emailHref ? <Link className={detailLink} href={emailHref}>View email history</Link> : null}
                {check.id === 'photos' && check.status !== 'working' ? <Link className={detailLink} href={filesHref}>View file checks</Link> : null}
              </div>
            </li>;
          })}
        </ul>
      </section>
      {side}
    </div>
  </>;
}
