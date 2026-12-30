import Link from 'next/link';
import { taskTime } from '@/lib/admin/task-time';
import {
  currentSetting,
  features,
  type Feature,
  type Panel,
} from '@/lib/control-centre/features';
import { SetupFacts, type OperationsSetup } from './operations-setup';

function rupees(paisa: number) {
  return (
    'Rs ' +
    (paisa / 100).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export function ControlUsage({
  panel,
  setup,
  matches,
  manage,
  loadedAt,
}: {
  panel: Panel;
  loadedAt: number;
  setup?: OperationsSetup;
  matches: (text: string) => boolean;
  manage: (feature: Feature) => void;
}) {
  const funded = setup?.deliveryFunding;
  const offer = currentSetting(panel.settings.deliverySubsidy, panel.now).rule;
  const budget = (offer.deliveryBudgetRs ?? 0) * 100;
  const workload = [
    ['Open orders', panel.volume.openOrders],
    [
      'Shops packing orders',
      panel.shops.filter((shop) => shop.packing > 0).length,
    ],
    ['Product reviews', panel.volume.reviews],
    ['Active staff', panel.volume.staff],
    ['Document views in the last 7 days', panel.proofAccesses],
    ['Changes waiting for review', panel.requests.length],
  ] as const;
  const cards = workload.filter(([title]) => matches(title));
  const topics: {
    key: Feature;
    description: string;
    href: string;
    link: string;
  }[] = [
    {
      key: 'deliverySubsidy',
      description: 'Delivery budget and spending',
      href: '/admin/orders',
      link: 'Open orders',
    },
    {
      key: 'reviewRewards',
      description: 'Points left for buyers',
      href: '/admin/loyalty',
      link: 'Check the points programme',
    },
    {
      key: 'warehouseBilling',
      description: 'Storage charges and credits',
      href: '/admin/orders/inventory#report',
      link: 'Open warehouse bills',
    },
    {
      key: 'shopAnalytics',
      description: 'Shop visits and product views',
      href: '/admin/analytics',
      link: 'Open activity reports',
    },
  ];
  const visible = topics.filter((item) =>
    matches([features[item.key].name, item.description, item.link].join(' ')),
  );
  return (
    <section aria-label="Usage and costs" className="space-y-4">
      <h2 className="text-xl font-bold">Usage and costs</h2>
      <p className="text-sm">
        Loaded on {taskTime(loadedAt)} Nepal time. Reload to see new orders or
        spending.
      </p>
      {!!cards.length && (
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {cards.map(([title, count]) => (
            <div
              key={title}
              className="flex flex-col justify-between gap-1 rounded-xl bg-[#f1ece4] p-4"
            >
              <dt className="text-sm">{title}</dt>
              <dd className="text-2xl font-bold tabular-nums">
                {count.toLocaleString('en-US')}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!visible.length && !cards.length && (
        <p>Nothing matched. Clear the search to see all reports.</p>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {visible.map(({ key, description, href, link }) => (
          <article
            key={key}
            className="flex min-w-0 flex-col gap-3 rounded-xl border bg-white p-4"
          >
            <h3 className="font-bold">{description}</h3>
            {key === 'deliverySubsidy' &&
              (funded ? (
                <div className="space-y-1 text-sm">
                  <p>Budget · {rupees(budget)}</p>
                  <p>
                    Left · {rupees(Math.max(0, budget - funded.spentPaisa))}
                  </p>
                  <p>Pauses and cancelled orders do not refill this budget.</p>
                </div>
              ) : (
                <p>
                  Spending is unavailable. Check the delivery records first.
                </p>
              ))}
            {key === 'warehouseBilling' && (
              <p className="text-sm">
                Check each shop’s consent, charges and credits before sending a
                bill.
              </p>
            )}
            <SetupFacts feature={key} setup={setup} now={panel.now} />
            <div className="mt-auto flex flex-wrap items-center gap-x-4 text-sm font-semibold">
              <Link
                className="inline-flex min-h-11 items-center underline"
                href={href}
              >
                {link}
              </Link>
              <button
                type="button"
                className="min-h-11 text-left text-[#a8232e]"
                onClick={() => manage(key)}
              >
                Manage<span className="sr-only"> {features[key].name}</span>
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
