import { AdminPageTitle } from '@/components/admin/page-help';
import { ReviewHandover } from '@/components/admin/review-handover';
import Link from 'next/link';
import { env } from 'cloudflare:workers';
import { notFound } from 'next/navigation';
import { requireStaffPage } from '@/lib/auth/staff';
import { requireDatabase } from '@/lib/db/d1';
import {
  reviewHandoverDesk,
  ReviewTaskConflict,
} from '@/lib/workflows/review-tasks';
import { sellerTaskTimestamp as sellerDate } from '@/lib/seller/task-presentation';
import { safeAdminReturnTo } from '@/lib/admin/return-context';
import { reviewTaskLabels } from '@/lib/admin/review-queue-view';
export const dynamic = 'force-dynamic';
export default async function AssignmentHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ returnTo?: string; name?: string }>;
}) {
  const { id } = await params,
    query = await searchParams;
  const actor = await requireStaffPage(
    '/admin/review-tasks/' + encodeURIComponent(id) + '/history',
    'account.self.manage',
    { readOnly: true },
  );
  let desk;
  try {
    desk = await reviewHandoverDesk(
      requireDatabase(env),
      actor.id,
      id,
      typeof query?.name === 'string' ? query.name : '',
    );
  } catch (error) {
    if (error instanceof ReviewTaskConflict) notFound();
    throw error;
  }
  return (
    <div className="mx-auto max-w-4xl space-y-5 [overflow-wrap:anywhere]">
      <Link
        className="section-link"
        href={safeAdminReturnTo(query?.returnTo, '/admin#seller-review-queue')}
      >
        Back to tasks
      </Link>
      <AdminPageTitle>
        <h1 className="section-title">Work assignment history</h1>
      </AdminPageTitle>
      <section aria-label="Current task" className="space-y-1">
        <h2 className="font-semibold">
          {reviewTaskLabels[desk.sourceType]}
          {desk.title ? ' · ' + desk.title : ''}
        </h2>
        <p>Current owner · {desk.currentOwner}</p>
        {desk.dueAt !== null ? <p>Due {sellerDate(desk.dueAt)}</p> : null}
        {desk.blocked ? <p>{desk.blocked}</p> : null}
      </section>
      {desk.form ? (
        <ReviewHandover actorId={actor.id} form={desk.form} />
      ) : null}
      <h2 className="text-lg font-semibold">Past assignments</h2>
      <p className="text-muted-foreground">
        Check the original record for approvals, payments and decisions.
      </p>
      {desk.history.length ? (
        <ol className="divide-y rounded-2xl border bg-card">
          {desk.history.map((item) => (
            <li key={item.id} className="space-y-2 p-5">
              <p className="font-semibold">
                {item.from} → {item.to}
              </p>
              <p className="text-sm text-muted-foreground">
                {item.actor} ·{' '}
                <time dateTime={new Date(item.occurredAt).toISOString()}>
                  {sellerDate(item.occurredAt)}
                </time>
              </p>
              <p>{item.reason}</p>
              {item.nextStep ? (
                <p>
                  <strong>Next step</strong>
                  <br />
                  {item.nextStep}
                </p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p>No one has changed this assignment yet.</p>
      )}
      {desk.history.length === 100 ? (
        <p className="text-sm">Showing the latest 100 changes.</p>
      ) : null}
    </div>
  );
}
export const metadata = { title: 'Task history · Admin' };
