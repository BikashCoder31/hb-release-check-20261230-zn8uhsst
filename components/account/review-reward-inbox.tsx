import Link from 'next/link';
import type { reviewRewardInbox } from '@/lib/incentives/review-rewards';

const date = (value: number) =>
  new Date(value).toLocaleString('en-GB', {
    timeZone: 'Asia/Kathmandu',
    dateStyle: 'medium',
    timeStyle: 'short',
  });
const link =
  'inline-flex min-h-11 items-center text-sm font-semibold underline';
export function ReviewRewardInbox({
  offers,
}: {
  offers: Awaited<ReturnType<typeof reviewRewardInbox>>;
}) {
  if (!offers.rows.length && offers.page === 1 && !offers.more) return null;
  return (
    <section
      className="mb-5 grid min-w-0 gap-3 rounded-xl border bg-white p-4 text-sm"
      aria-label="Review points to check"
    >
      <h2 className="text-lg font-semibold">Review points to check</h2>
      <p>
        Points are limited. We check your purchase and the points left when you
        claim. Times are in Nepal.
      </p>
      <ul className="divide-y">
        {offers.rows.map((row) => (
          <li key={row.reviewId} className="py-3 [overflow-wrap:anywhere]">
            <p className="font-semibold">
              {row.product} · {row.points} points
            </p>
            <p>
              Order {row.orderNumber} · Offer ends {date(row.until)}
            </p>
            {row.state === 'pending' ? (
              <p>Waiting for a review check. Come back after approval.</p>
            ) : (
              <>
                {row.state === 'paused' && (
                  <p>Points are paused or the limit has been reached.</p>
                )}
                {row.state === 'waiting' && (
                  <p>
                    Check after {date(row.after)} when the return period ends.
                  </p>
                )}
                <Link
                  className={link}
                  href={
                    '/account/reviews/' +
                    encodeURIComponent(row.orderNumber) +
                    '#review-points-' +
                    encodeURIComponent(row.reviewId)
                  }
                >
                  Check this claim
                </Link>
              </>
            )}
          </li>
        ))}
      </ul>
      {(offers.page > 1 || offers.more) && (
        <nav className="flex gap-3" aria-label="Review offer pages">
          {offers.page > 1 && (
            <Link
              className={link}
              href={'/account/rewards?reviewPage=' + (offers.page - 1)}
            >
              Previous offers
            </Link>
          )}
          {offers.more && (
            <Link
              className={link}
              href={'/account/rewards?reviewPage=' + (offers.page + 1)}
            >
              More offers
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
