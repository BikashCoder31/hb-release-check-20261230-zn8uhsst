'use client';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  ClipboardCheck,
  CreditCard,
  Files,
  PackageCheck,
} from 'lucide-react';
import { taskTime } from '@/lib/admin/task-time';
import type { ServiceOverview } from '@/lib/control-centre/service-checks';
import type { LedgerReadiness } from '@/lib/operations/ledger-readiness';
import type { PaymentCheck } from '@/lib/payments/local-check';
import type { LocalMailCheck } from '@/lib/email/local-mail-check';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';
import { PaymentCheckResult, PaymentReadinessPanel } from './payment-check';
import { SetupFacts, setupNote } from './operations-setup';

const back = '/admin/control-centre?view=setup';
const link =
  'inline-flex min-h-11 items-center py-2 text-sm font-semibold text-[#173154] underline underline-offset-4';
const action =
  'inline-flex min-h-11 items-center justify-center rounded-lg bg-[#14213d] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60';
const label = 'text-base font-bold text-[#14213d]';
const caution =
  'rounded-lg bg-[#fff4df] px-3 py-2 text-sm leading-6 text-[#664413]';
const moneyRecords: Record<LedgerReadiness, string> = {
  ready: 'Records checked',
  absent: 'Update missing',
  partial: 'Update incomplete',
  changed: 'Records differ',
  unavailable: 'Check unavailable',
};
const times = (at: number) => taskTime(at) + ' Nepal time';
function setting(
  feature:
    | 'conversionPayments'
    | 'reviewRewards'
    | 'proofMaintenance'
    | 'warehouseInventory',
) {
  return back + '&task=' + feature + '#setup-' + feature;
}
type Answer =
  | { task: 'payment'; checkedAt: number; result: PaymentCheck }
  | { task: 'email'; checkedAt: number; result: LocalMailCheck };
function Practice({
  task,
  actor,
  allowed,
}: {
  task: Answer['task'];
  actor: string;
  allowed: boolean;
}) {
  const [result, setResult] = useState<Answer>();
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const title = task === 'payment' ? 'payment' : 'email';
  if (!allowed) return null;
  async function check() {
    if (busy) return;
    setBusy(true);
    setIssue('');
    setResult(undefined);
    try {
      const response = await fetch('/api/admin/control-centre/service-checks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [ACTOR_INTENT_HEADER]: actor,
        },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ task }),
      });
      if (response.status === 403 || response.status === 401) {
        setIssue(
          'Reopen Service checks as a Super Admin in the checked local preview.',
        );
        return;
      }
      if (!response.ok) throw Error();
      const answer: Answer = await response.json();
      if (
        answer?.task !== task ||
        !Number.isSafeInteger(answer.checkedAt) ||
        (answer.task === 'email'
          ? !['passed', 'failed'].includes(answer.result?.state)
          : typeof answer.result?.passed !== 'boolean' ||
            !Array.isArray(answer.result?.steps))
      )
        throw Error();
      setResult(answer);
    } catch {
      setIssue(
        'We could not finish this test. Check the local preview and try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  const passed =
    result &&
    (result.task === 'payment'
      ? result.result.passed
      : result.result.state === 'passed');
  return (
    <div className="space-y-3">
      <button type="button" disabled={busy} className={action} onClick={check}>
        {busy
          ? 'Checking ' + title + '…'
          : 'Test ' + title + (result || issue ? ' again' : '')}
      </button>
      {issue && (
        <p role="alert" className={caution}>
          {issue}
        </p>
      )}
      {result && (
        <div
          className={
            passed
              ? 'space-y-2 rounded-lg bg-[#e6f4ea] p-3 text-[#194e38]'
              : caution
          }
        >
          {result.task === 'payment' ? (
            <PaymentCheckResult result={result.result} />
          ) : (
            <output className="block">{result.result.message}</output>
          )}
          <p className="mt-2 text-xs">Local test · {times(result.checkedAt)}</p>
        </div>
      )}
    </div>
  );
}

function Section({
  id,
  title,
  icon: Icon,
  children,
}: {
  id: string;
  title: string;
  icon: typeof Files;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={id + '-title'}
      className="min-w-0 scroll-mt-28 space-y-4 rounded-2xl border border-[#ded7cc] bg-white p-4 sm:p-6"
    >
      <h2
        className="flex items-center gap-3 text-lg font-bold"
        id={id + '-title'}
      >
        <Icon
          size={22}
          className="shrink-0 text-[#865330]"
          aria-hidden="true"
        />
        {title}
      </h2>
      {children}
    </section>
  );
}

export function ServiceChecks({
  view,
  actor,
}: {
  view: ServiceOverview;
  actor: string;
}) {
  const { setup, documents, now, payment, mail, sender, local } = view;
  const { station, shipping, recovery } = setup;
  const keys = setupNote('proofMaintenance', setup, now);
  const equipment = setupNote('warehouseInventory', setup, now);
  const sharedPickup = setupNote('combinedShipping', setup, now);
  const fees = setup.feeRecords ?? 'unavailable';
  const points = setup.pointRecords ?? 'unavailable';
  return (
    <div className="mx-auto max-w-4xl space-y-5 text-sm leading-6 text-[#253551] [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <Link className={link} href={back}>
          <ArrowLeft size={16} aria-hidden="true" className="mr-2" />
          Back to Check setup
        </Link>
        <span>Checked {times(now)}</span>
      </div>
      <div className="space-y-2">
        <p className="max-w-2xl text-base leading-6">
          {local
            ? 'Local preview. Try a sample without using a real order or contacting anyone. Test results clear when you leave this page.'
            : 'Review the saved checks for this site. Sample payments and emails are available only in the checked local preview.'}
        </p>
        <nav aria-label="Jump to a check" className="flex flex-wrap gap-x-5">
          {[
            ['documents', 'Documents'],
            ['records', 'Fees and points'],
            ['equipment', 'Equipment'],
            ['delivery', 'Payment and email'],
          ].map(([id, name]) => (
            <a key={id} className={link} href={'#' + id}>
              {name}
            </a>
          ))}
        </nav>
      </div>
      <Section id="documents" icon={Files} title="Seller documents">
        {documents ? (
          <>
            <dl className="grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-4">
              {(
                [
                  ['Encrypted', documents.protected],
                  ['Awaiting protection', documents.older],
                  ['Need review', documents.review],
                  ['Open requests', documents.pending],
                ] as const
              ).map(([name, count]) => (
                <div key={name} className="border-l-2 border-[#dfd6c8] pl-3">
                  <dt className="text-[#4b5870]">{name}</dt>
                  <dd className="mt-1 text-xl font-bold tabular-nums">
                    {count.toLocaleString('en-US')}
                  </dd>
                </div>
              ))}
            </dl>
            {documents.retainedPlain > 0 && (
              <p className={caution}>
                {documents.retainedPlain.toLocaleString('en-US')}{' '}
                {documents.retainedPlain === 1
                  ? 'original file is'
                  : 'original files are'}{' '}
                still stored without encryption. Making a protected copy keeps
                the original.
              </p>
            )}
          </>
        ) : (
          <p className={caution}>
            We could not count the documents. Open the document list to check
            them.
          </p>
        )}
        {keys ? (
          <p className={caution}>{keys}</p>
        ) : recovery?.verified && recovery.lastPassedAt ? (
          <p>
            Recovery checked with the current keys ·{' '}
            {times(recovery.lastPassedAt)}
          </p>
        ) : (
          <p>Test recovery with the current keys before you approve a copy.</p>
        )}
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <Link href="/admin/proof-maintenance" className={action}>
            Check documents
            <ChevronRight aria-hidden="true" size={17} />
          </Link>
          <Link href={setting('proofMaintenance')} className={link}>
            Document settings
          </Link>
        </div>
      </Section>
      <Section
        id="records"
        icon={ClipboardCheck}
        title="Seller fees and review points"
      >
        {fees !== 'ready' || points !== 'ready' ? (
          <p className={caution}>
            Ask the service owner to check any records that did not pass. This
            page never installs an update.
          </p>
        ) : (
          <p>
            Both sets of records passed. Check the account, budget and approvals
            before turning on either feature.
          </p>
        )}
        {(['fees', 'points'] as const).map((kind) => {
          const fee = kind === 'fees';
          const state = fee ? fees : points;
          return (
            <div key={kind} className="space-y-1.5 border-t pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={label}>
                  {fee ? 'Registration fees' : 'Review points'}
                </h3>
                <span
                  className={
                    'rounded-md px-2 py-1 font-semibold ' +
                    (state === 'ready'
                      ? 'bg-[#e6f4ea] text-[#194e38]'
                      : 'bg-[#fff4df] text-[#664413]')
                  }
                >
                  {moneyRecords[state]}
                </span>
              </div>
              {fee ? (
                <p>
                  {!setup.conversions
                    ? setup.practiceRegistrations
                      ? 'Practice only. Real registrations and fee collection are off here.'
                      : 'Registration is unavailable here. You cannot take a fee.'
                    : !setup.receivingAccount
                      ? 'Choose a verified receiving account to charge a fee.'
                      : 'Receiving account checked.'}{' '}
                  {state !== 'ready'
                    ? 'Keep registration free until the fee records pass.'
                    : 'Registration starts free.'}
                </p>
              ) : (
                <>
                  <p>
                    {state !== 'ready' &&
                      'Leave review points off until the records pass. '}
                    Only a funded loyalty programme can pay points. Use the same
                    amount for all ratings.
                  </p>
                  <SetupFacts feature="reviewRewards" setup={setup} now={now} />
                </>
              )}
              <div className="flex flex-wrap gap-x-5">
                <Link
                  className={link}
                  href={setting(fee ? 'conversionPayments' : 'reviewRewards')}
                >
                  {fee ? 'Fee settings' : 'Points settings'}
                </Link>
                <Link
                  className={link}
                  href={fee ? '/admin/upgrade-fees' : '/admin/loyalty'}
                >
                  {fee ? 'Fees and waivers' : 'Loyalty programme'}
                </Link>
                {fee && (
                  <Link
                    className={link}
                    href="/admin/business-settings#company-bank-accounts"
                  >
                    Bank accounts
                  </Link>
                )}
              </div>
            </div>
          );
        })}
      </Section>
      <Section
        id="equipment"
        icon={PackageCheck}
        title="Printer, scanner and courier"
      >
        <p>
          Arrange a test pickup and return with the courier. Use an empty
          parcel. Print and scan its label. Check and record the handover,
          tracking and return.
        </p>
        {station && (
          <p className="font-semibold">Open bins · {station.openBins}</p>
        )}
        {equipment ? (
          <p className={caution}>{equipment}</p>
        ) : station?.verification === 'operator' ? (
          <p>Staff recorded all four steps.</p>
        ) : null}
        <SetupFacts feature="warehouseInventory" setup={setup} now={now} />
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/admin/orders/inventory#station" className={action}>
            Open equipment check
            <ChevronRight aria-hidden="true" size={17} />
          </Link>
          <Link href="/admin/orders/custody#locations" className={link}>
            Sites and bins
          </Link>
          <Link href={setting('warehouseInventory')} className={link}>
            Stock settings
          </Link>
        </div>
        <div className="space-y-2 border-t pt-4">
          <h3 className={label}>Shared pickups</h3>
          {shipping && (
            <p>Manual couriers with tracking · {shipping.couriers}</p>
          )}
          {sharedPickup && <p className={caution}>{sharedPickup}</p>}
          <Link href="/admin/orders/delivery-partners" className={link}>
            Couriers
          </Link>
        </div>
      </Section>
      <Section id="delivery" icon={CreditCard} title="Payment and email">
        <div className="space-y-3">
          <h3 className={label}>Payment</h3>
          {local ? (
            payment ? (
              <PaymentReadinessPanel data={payment} />
            ) : (
              <p className={caution}>
                We could not check payment records here. Reload the page.
              </p>
            )
          ) : (
            <>
              {setup.bankOrders === false && (
                <p className={caution}>
                  We could not confirm bank transfers. Check that the NPR
                  receiving account is verified in{' '}
                  <Link
                    className="font-semibold underline"
                    href="/admin/business-settings#company-bank-accounts"
                  >
                    Company bank accounts
                  </Link>
                  . Ask the service owner to check the payment records.
                </p>
              )}
              <p>
                Use only an approved test payment method for a test order. Never
                send real money for a test.
              </p>
              <p>
                For a real bank transfer, check the receipt against the bank
                record before you release the order.
              </p>
            </>
          )}
          <Practice
            task="payment"
            actor={actor}
            allowed={!!(local && payment?.simulated && payment.qr)}
          />
          <Link className={link} href="/admin/payments">
            Open payments
          </Link>
        </div>
        <div className="space-y-3 border-t pt-4">
          <h3 className={label}>Email</h3>
          {mail && <p>{mail.message}</p>}
          <Practice
            task="email"
            actor={actor}
            allowed={!!(local && mail?.eligible)}
          />
          <p
            className={sender?.state === 'action_needed' ? caution : undefined}
          >
            {view.separateMailLog &&
              'Staging keeps a separate email log. Ask the hosting owner to check the times and results of the last two runs. '}
            {sender?.lastObservedAt != null
              ? (view.separateMailLog
                  ? 'Saved email check · '
                  : 'Email service · ') +
                {
                  healthy: 'Working',
                  degraded: 'Needs a check',
                  unknown: 'Unknown',
                  action_needed: 'Needs help',
                }[sender.state] +
                ' · ' +
                times(sender.lastObservedAt)
              : view.separateMailLog
                ? null
                : sender?.state === 'action_needed'
                  ? 'Email service · Needs help. The first check is overdue. Ask the service owner to check the email schedule.'
                  : 'No recent email service check is available.'}{' '}
            Open email delivery to check failed or waiting messages.
          </p>
          <div className="flex flex-wrap gap-x-5">
            <Link className={link} href="/admin/business-emails">
              Email delivery
            </Link>
            <Link className={link} href="/admin/order-emails">
              Order emails
            </Link>
          </div>
        </div>
      </Section>
      <div className="flex flex-wrap justify-between gap-x-5">
        <Link className={link} href={back}>
          Back to Check setup
        </Link>
        <Link className={link} href="/admin/system-health">
          System health and backups
        </Link>
      </div>
    </div>
  );
}
