import Link from 'next/link';
import { incentiveDate } from '@/lib/incentives/presentation';
import type { ConversionQueueData } from '@/lib/managed-commerce/conversion-queue';
const labels = {
  evidence: 'Check business documents',
  grant: 'Send a preparation note',
  submit: 'Review the request',
  correct: 'Waiting for the shop',
  schedule: 'Check the planned date',
  fee_hold: 'Check fee status',
};
const pageHref = (page: number) =>
  '/admin/sellers?conversionPage=' + page + '#seller-conversions';
export function ConversionQueue({
  data,
  native,
}: {
  data: ConversionQueueData | null;
  native: boolean;
}) {
  return (
    <section
      id="seller-conversions"
      aria-labelledby="conversion-queue-heading"
      className="min-w-0 scroll-mt-28 space-y-2 rounded-2xl border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      <h2 id="conversion-queue-heading" className="font-heading text-xl">
        Registered shop requests
      </h2>
      {!native ? (
        <p>
          Real shop upgrades are unavailable here. To check a practice request,
          open the shop’s page in the local preview. Use sample details only.
        </p>
      ) : !data ? (
        <p>Reopen Sellers to check the latest requests.</p>
      ) : (
        <>
          {!data.requests.length ? (
            <p>No requests for you on this page.</p>
          ) : (
            <ul className="divide-y">
              {data.requests.map((row) => (
                <li key={row.sellerId}>
                  <Link
                    href={
                      '/admin/sellers/' +
                      encodeURIComponent(row.sellerId) +
                      '#registered-conversion'
                    }
                    className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-3"
                  >
                    <span className="font-semibold underline underline-offset-4">
                      {row.name || 'Open shop'} · {labels[row.step]}
                    </span>
                    <span>{incentiveDate(row.at)} Nepal time</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {data.more || data.page > 1 ? (
            <nav
              aria-label="Registered shop review pages"
              className="flex flex-wrap items-center gap-4"
            >
              {data.page > 1 ? (
                <Link
                  className="section-link min-h-11"
                  href={pageHref(data.page - 1)}
                >
                  Earlier requests
                </Link>
              ) : null}
              <span>Page {data.page}</span>
              {data.more ? (
                <Link
                  className="section-link min-h-11"
                  href={pageHref(data.page + 1)}
                >
                  More requests
                </Link>
              ) : null}
            </nav>
          ) : null}
        </>
      )}
    </section>
  );
}
