import type { shopActivity } from '@/lib/sellers/shop-activity';

export function ShopActivity({
  activity,
}: {
  activity: Awaited<ReturnType<typeof shopActivity>>;
}) {
  if (!activity) return null;
  return (
    <section
      aria-labelledby="shop-activity"
      className="space-y-3 rounded-2xl border bg-card p-5"
    >
      <h2 id="shop-activity" className="font-heading text-2xl">
        Shop activity
      </h2>
      <p className="text-sm">
        Last {activity.days} {activity.days === 1 ? 'day' : 'days'}. Counts
        appear after {activity.minimum} separate visits. One visit can include
        several views.
      </p>
      <dl className="grid gap-4 sm:grid-cols-2">
        {(['shop', 'products'] as const).map((key) => (
          <div key={key}>
            <dt className="font-semibold">
              {key === 'shop' ? 'Shop page' : 'Current product pages'}
            </dt>
            <dd>
              {activity[key] ? (
                <>
                  {activity[key].views} views · {activity[key].sessions} visits
                </>
              ) : (
                'Not enough visits yet'
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
