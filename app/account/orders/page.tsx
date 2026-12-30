import { PackingInbox } from '@/components/commerce/packing-inbox';
import { showControl } from '@/lib/control-centre/access';
import { reminderOptions } from '@/lib/reviews/tools';
import { env } from 'cloudflare:workers';
import Link from 'next/link';
import { ReceiptText } from 'lucide-react';
import { CustomerOrderList } from '@/components/account/order-list';
import { accountSurface } from '@/components/account/account-sections';
import { AnswerDetails } from '@/components/forms/answer-details';
import { requireCustomerPage } from '@/lib/auth/customer';
import { requireDatabase } from '@/lib/db/d1';
import { listCustomerReviewAnswerHistory } from '@/lib/db/repositories/customers';
import { currentOrderTab, readCustomerOrderPage } from '@/lib/orders/customer-order-list';

export const dynamic = 'force-dynamic';

export default async function CustomerOrdersPage({
  searchParams,
}: {
  searchParams?: Promise<{ reviewAt?: string; reviewId?: string; tab?: string; page?: string; q?: string }>;
} = {}) {
  const customer = await requireCustomerPage('/account/orders');
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const params = await searchParams;
  const query = typeof params?.q === 'string' ? params.q.slice(0, 100).trim() : '';
  const at = params?.reviewAt ? Number(params.reviewAt) : NaN;
  const after =
    Number.isSafeInteger(at) &&
    at >= 0 &&
    params?.reviewId &&
    params.reviewId.length <= 191
      ? { createdAt: at, id: params.reviewId }
      : undefined;
  const extraFilters = await showControl(db, 'orderFilters');
  const tab = currentOrderTab(params?.tab, extraFilters);
  const [history, reviewHistory, reminders] = await Promise.all([
    readCustomerOrderPage(db, { id: customer.userId, authSubject: customer.authSubject }, tab, query, params?.page),
    listCustomerReviewAnswerHistory(db, customer.userId, after),
    reminderOptions(db, customer.userId),
  ]);
  const search = new URLSearchParams({tab, page: String(history.current)});
  if (query) search.set('q', query);
  return (
    <div className="min-w-0">
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 text-sm text-[#465573]">
        <Link href="/account" className="inline-flex min-h-11 items-center hover:underline">Your account</Link>
        <span aria-hidden="true">/</span><span aria-current="page">My orders</span>
      </nav>
      <h1 className="mb-6 font-heading text-4xl tracking-tight sm:text-5xl">My orders</h1>
      <PackingInbox db={db} actor={{role:'customer',customer:{id:customer.userId,authSubject:customer.authSubject},receiptTokenHash:null}}/>
      <CustomerOrderList extraFilters={extraFilters} orders={history.orders} history={history} tab={tab} query={query}
        reminders={{actorId: customer.userId, ...reminders}} />
      {reviewHistory.entries.length ? (
        <section
          className="mt-7 space-y-4"
          aria-label="Your review answer history"
        >
          <h2 className="font-heading text-2xl">
            Your previous review answers
          </h2>
          {reviewHistory.entries.map(({ orderNumber, answer }) => (
            <div key={answer.id}>
              <p className="mb-2 text-sm font-semibold">Order {orderNumber}</p>
              <a className="inline-flex min-h-11 items-center text-sm font-semibold underline" href={'/account/reviews/' + encodeURIComponent(orderNumber)}>
                Review this order and share private feedback
              </a>
              <AnswerDetails answer={answer} />
            </div>
          ))}
          {reviewHistory.nextCursor ? (
            <a
              className="inline-flex min-h-11 items-center rounded-lg border px-4 py-2 text-sm font-medium"
              href={`/account/orders?${search}&reviewAt=${reviewHistory.nextCursor.createdAt}&reviewId=${encodeURIComponent(reviewHistory.nextCursor.id)}`}
            >
              Next 50 review answers
            </a>
          ) : null}
        </section>
      ) : null}
      <div className={accountSurface + ' mt-6 flex items-start gap-3 p-5'}>
        <ReceiptText className="mt-0.5 size-5 shrink-0 text-primary" />
        <div>
          <p className="font-semibold">Bought something as a guest?</p>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Use the private receipt link you received after checkout to view
            that order.
          </p>
          <div className="mt-1 flex flex-wrap gap-x-4">
            <Link href="/track" className="section-link inline-flex min-h-11 items-center">Track an order</Link>
            <Link href="/help#tracking" className="section-link inline-flex min-h-11 items-center">
              Help finding a guest order →
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export const metadata = { title: 'Orders' };
