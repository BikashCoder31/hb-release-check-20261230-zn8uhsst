import Link from 'next/link';
import type { AdminWorkSummary } from '@/lib/db/repositories/admin-workspace';

const destinations = [
  {
    key: 'payouts',
    label: 'Payout approvals',
    href: '/admin/payouts?stage=ready',
  },
  {
    key: 'highValueRefunds',
    label: 'High-value refunds',
    href: '/admin/cases?view=approvals&sort=oldest',
  },
  {
    key: 'promotions',
    label: 'Promotion approvals',
    href: '/admin/governance?view=promotions',
  },
] as const;

// Navigation only. Each source still owns its authorisation and decision.
export function ApprovalCentre({
  approvals,
  report = false,
}: {
  approvals: AdminWorkSummary['approvals'];
  report?: boolean;
}) {
  const title = report ? 'Pending confirmations' : 'Approval Centre';
  const rows = [...destinations].sort(
    (a, b) => Number(approvals?.[b.key] ?? 0) - Number(approvals?.[a.key] ?? 0),
  );
  return (
    <section
      aria-label={title}
      className={
        report
          ? 'rounded-2xl border bg-card p-5'
          : 'today-panel today-side-panel'
      }
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-1 text-sm leading-6 text-muted-foreground">
        {report
          ? 'Your Super Admin decisions apply directly after the required checks. Check the start date before you confirm.'
          : 'Open a list to check the request. Leave your own requests for another reviewer.'}
      </p>
      {!approvals && (
        <output className="mt-2 block text-sm">
          We could not count these requests. Open a list to check.
        </output>
      )}
      <ul className={'mt-3 grid gap-2 ' + (report ? 'md:grid-cols-3' : '')}>
        {rows.map(({ key, href, label }) => (
          <li key={key} className="min-w-0">
            <Link
              className="flex min-h-12 items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2 text-sm font-semibold hover:border-primary"
              href={href}
            >
              <span>{label}</span>
              <span className="tabular-nums">
                {approvals ? approvals[key] : 'Open'}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
