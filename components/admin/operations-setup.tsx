import Link from 'next/link';
import { taskTime } from '@/lib/admin/task-time';
import {
  currentSetting,
  features,
  type Feature,
  type Panel,
} from '@/lib/control-centre/features';
import { examples } from '@/lib/control-centre/examples';

import {
  controlDependencies,
  controlStatus,
  setupNote,
  usesVisitCounts,
  type OperationsSetup,
} from '@/lib/control-centre/operational-status';
export { setupNote, type OperationsSetup };
type Tool = { key: Feature; instructions: string; link?: [string, string] };
const groups: { title: string; tools: Tool[] }[] = [
  {
    title: 'Register a seller',
    tools: [
      {
        key: 'sellerConversion',
        instructions:
          'Check the same owner, business and bank details. Start free or set the fee before the next request.',
        link: ['Review seller requests', '/admin/sellers#seller-conversions'],
      },
      {
        key: 'conversionPayments',
        instructions:
          'Collect only an approved charge. Check the exact bank credit. Free applications need no receipt.',
        link: ['Fees and waivers', '/admin/upgrade-fees'],
      },
    ],
  },
  {
    title: 'Protect older documents',
    tools: [
      {
        key: 'proofMaintenance',
        instructions:
          'Test recovery first. Check and approve each copy. Never paste a key into a form.',
        link: ['Check documents', '/admin/proof-maintenance'],
      },
    ],
  },
  {
    title: 'Change a quantity or payment method',
    tools: [
      {
        key: 'orderAdjustments',
        instructions:
          'The buyer and shop must agree before packing. Start from an eligible cash order. Check the new total and payment method. Paid orders need separate help.',
        link: ['Find an order', '/admin/orders'],
      },
    ],
  },
  {
    title: 'Points, custom work and shared deliveries',
    tools: [
      {
        key: 'reviewRewards',
        instructions:
          'Set points per review, both limits and an offer period within the loyalty programme. Check the funding first.',
        link: ['Loyalty programme', '/admin/loyalty'],
      },
      {
        key: 'customProduction',
        instructions:
          'The buyer and shop agree in Product questions. A matching paid bank order is needed. Packing waits for a quality check.',
        link: ['Find an order', '/admin/orders'],
      },
      {
        key: 'combinedShipping',
        instructions:
          'Both shops must allow parcel storage. Check one prepaid order, two sealed parcels at one site and the courier quote. Keep both receipts.',
        link: ['Check eligible parcels', '/admin/orders/combined-shipping'],
      },
    ],
  },
  {
    title: 'Warehouse, printer and courier',
    tools: [
      {
        key: 'warehouseCustody',
        instructions:
          'Super Admin can add a bin before turning on storage. You can still release a stored parcel while storage is paused.',
      },
      {
        key: 'parcelHandover',
        instructions:
          'Keep packing slips and parcel codes on for the same shop. The seller checks the saved weight and tracking number at pickup.',
        link: ['Check booked pickups', '/admin/orders/dispatch'],
      },
      {
        key: 'warehouseInventory',
        instructions:
          'Set up a site and bins in Parcel storage. Print and scan a sample. Record a courier check before moving stock.',
        link: ['Stock and equipment checks', '/admin/orders/inventory'],
      },
      {
        key: 'warehouseBilling',
        instructions:
          'Start with free storage. To charge, agree on the price with each shop before taking new goods.',
        link: ['Stock and fees by shop', '/admin/orders/inventory#report'],
      },
      {
        key: 'packingPhotos',
        instructions:
          'Check private storage and who can view the photo. Keep faces and personal details out of the picture.',
        link: ['Check private storage', '/admin/control-centre/service-checks'],
      },
      {
        key: 'assistedPacking',
        instructions:
          'Ask the seller for permission first. They can stop staff help later.',
      },
    ],
  },
  {
    title: 'Delivery charges',
    tools: [
      {
        key: 'ncmWeights',
        instructions:
          'Check the courier connection and test a light and a heavy parcel before you change the rate.',
        link: ['Check delivery rates', '/admin/delivery-rates'],
      },
      {
        key: 'deliverySubsidy',
        instructions:
          'Set the most you can spend and the most one order can save. Check the amounts in Approvals before you approve.',
      },
    ],
  },
  {
    title: 'Gift seasons and reports',
    tools: [
      {
        key: 'seasonalGifts',
        instructions:
          'Choose an occasion in the catalogue. Open Group and gift season to set the dates in Nepal time. Pausing keeps the dates.',
        link: [
          'Edit gift seasons',
          '/admin/catalog?view=occasions#gift-seasons',
        ],
      },
      {
        key: 'discoveryReports',
        instructions:
          'Check that visits are counted. The report hides small groups to protect shoppers.',
        link: [
          'View gift reports',
          '/admin/catalog?view=occasions#gift-seasons',
        ],
      },
    ],
  },
];

export function AnalyticsSettingsLink() {
  return (
    <Link
      className="inline-flex min-h-11 items-center font-semibold underline"
      href="/admin/business-settings?setting=first_party_analytics_policy"
      prefetch={false}
    >
      Check analytics and retention
    </Link>
  );
}

export function SetupFacts({
  feature,
  setup,
  now,
}: {
  feature: Feature;
  setup?: OperationsSetup;
  now: number;
}) {
  if (!setup) return null;
  const { station, funding, recovery, shipping } = setup;
  const notes: string[] = [];
  if (feature === 'warehouseCustody' && station)
    return (
      <p className="text-sm">
        Open bins · {station.openBins}.{' '}
        <Link className="underline" href="/admin/orders/custody#locations">
          Manage sites and bins
        </Link>
      </p>
    );
  if (feature === 'parcelHandover' && shipping?.weights)
    notes.push(
      'Parcel weight records are ready. Each parcel still needs its own weight and a booked pickup.',
    );
  if (feature === 'conversionAssistance' && setup.conversions === false)
    notes.push(
      'Staff help cannot open real shop upgrades here. Only the shop owner can invite staff and send a request when activation is open.',
    );
  if (usesVisitCounts(feature) && setup.analytics !== undefined)
    return (
      <p className="text-sm">
        {setup.analytics === null
          ? 'Visit settings unavailable.'
          : setup.analytics
            ? 'Visit counting is on.'
            : 'Visit counting is off.'}{' '}
        <AnalyticsSettingsLink />
      </p>
    );
  if (feature === 'deliverySubsidy' && setup.deliveryFunding) {
    const { orders, spentPaisa } = setup.deliveryFunding;
    notes.push(
      'Used on ' +
        orders.toLocaleString('en-US') +
        ' orders · Rs ' +
        (spentPaisa / 100).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }) +
        ' in total.',
    );
  }
  if (
    (feature === 'warehouseInventory' || feature === 'warehouseBilling') &&
    station
  ) {
    if (
      station.stage &&
      station.stage !== 'none' &&
      station.stage !== 'problem'
    ) {
      const next = {
        scanned: 'Record the handover.',
        handed: 'Check the tracking number.',
        tracked: 'Confirm the parcel came back.',
      };
      notes.push(
        next[station.stage] +
          (station.due
            ? ' Finish by ' + taskTime(station.due) + ' Nepal time.'
            : ''),
      );
    }
    if (station.verification === 'earlier')
      notes.push(
        'The last check used the earlier steps. At renewal, follow one sample through to its return.',
      );
    if (station.expires)
      notes.push(
        'Equipment check ' +
          (station.expires > now ? 'expires ' : 'expired ') +
          taskTime(station.expires) +
          ' Nepal time.',
      );
    if (!station.weightsReady)
      notes.push(
        'Picking and release need the parcel weight update. Ask the service owner to check it.',
      );
  }
  if (feature === 'proofMaintenance' && recovery && setup.proofKeys) {
    if (recovery.verified && recovery.lastPassedAt)
      notes.push(
        'Recovery checked with the current keys on ' +
          taskTime(recovery.lastPassedAt) +
          ' Nepal time.',
      );
    else
      notes.push(
        'Run Test recovery first. Check and approve each copy before you make it.',
      );
  }
  if (feature === 'reviewRewards' && funding) {
    if (funding.state === 'active' || funding.state === 'exhausted')
      notes.push(
        'Points left in the shared budget · ' +
          funding.availableToday.toLocaleString('en-US') +
          ' today and ' +
          funding.availableTotal.toLocaleString('en-US') +
          ' in total.',
      );
    if (setup.rewardLedger && funding.reviewIssued)
      notes.push(
        'Points given for reviews · ' +
          funding.reviewIssued.today.toLocaleString('en-US') +
          ' today and ' +
          funding.reviewIssued.total.toLocaleString('en-US') +
          ' in total.',
      );
    if (funding.state === 'exhausted')
      notes.push(
        'No points are available today. Check the budget before offering more.',
      );
    if (funding.state === 'paused')
      notes.push(
        'The loyalty programme is paused. Check its dates and budget before you resume.',
      );
    if (funding.state === 'unavailable')
      notes.push('Set up a funded loyalty programme first.');
    if (funding.state === 'upcoming' && funding.startsAt)
      notes.push(
        'The loyalty programme starts ' +
          taskTime(funding.startsAt) +
          ' Nepal time.',
      );
    if (funding.endsAt)
      notes.push(
        'Programme ' +
          (funding.endsAt <= now ? 'ended ' : 'ends ') +
          taskTime(funding.endsAt) +
          ' Nepal time.',
      );
  }
  if (feature === 'orderAdjustments' && setup.bankOrders === false)
    notes.push(
      'Cash changes only. A bank transfer needs a verified receiving account and payment records.',
    );
  if (feature === 'combinedShipping' && shipping?.couriers)
    notes.push(
      'Manual couriers with tracking · ' +
        shipping.couriers +
        '. Both shops need parcel storage.',
    );
  return notes.length ? (
    <div className="space-y-1 text-sm text-[#465573]">
      {notes.map((t) => (
        <p key={t}>{t}</p>
      ))}
    </div>
  ) : null;
}
export function SetupChecks({
  task,
  panel,
  now,
  setup,
  open,
  matches,
}: {
  task?: Feature;
  panel: Panel;
  now: number;
  setup?: OperationsSetup;
  open: (key: Feature) => void;
  matches: (value: string) => boolean;
}) {
  const showChecks = matches(
    'service checks payments email printer courier documents fees points equipment',
  );
  const groupsShown = groups
    .map((group) => ({
      ...group,
      tools: group.tools.filter(({ key, instructions }) =>
        matches(
          [
            group.title,
            features[key].name,
            instructions,
            ...examples[key],
          ].join(' '),
        ),
      ),
    }))
    .filter((g) => g.tools.length);
  return (
    <section aria-label="Setup checks" className="space-y-4">
      <div className="max-w-2xl space-y-1">
        <h2 className="text-xl font-bold">Check setup before you start</h2>
        <p>
          Choose a task to see the saved rule and the checks that still apply.
          Opening a tool keeps its current settings.
        </p>
      </div>
      {showChecks && (
        <div
          id="service-checks"
          className="flex scroll-mt-24 flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#d3dce9] bg-[#edf3fa] p-4"
        >
          <div className="max-w-xl">
            <h3 className="font-bold">Service checks</h3>
            <p className="mt-1 text-sm leading-6">
              Check documents, fees, points and equipment. Try a sample payment
              or email in the local preview.
            </p>
          </div>
          <Link
            href="/admin/control-centre/service-checks"
            className="inline-flex min-h-11 items-center rounded-lg bg-[#14213d] px-4 py-2 text-sm font-semibold text-white"
          >
            Open service checks
          </Link>
        </div>
      )}
      {groupsShown.map(({ title, tools }) => (
        <details
          key={title}
          open={
            task && tools.some((tool) => tool.key === task) ? true : undefined
          }
          className="min-w-0 rounded-2xl border bg-white px-4"
        >
          <summary className="min-h-12 cursor-pointer py-3 font-semibold">
            {title}
          </summary>
          {tools.map(({ key, instructions, link }) => {
            const setting = currentSetting(panel.settings[key], now);
            const { rule } = setting;
            const status =
              rule.mode === 'selected'
                ? rule.shops.length + ' selected shops'
                : { on: 'On', off: 'Off', paused: 'Paused' }[rule.mode];
            const parents = controlDependencies(key);
            const access = controlStatus(panel.settings, key, now, setup);
            const note =
              access.status === 'Check setup'
                ? access.detail
                : setupNote(key, setup, now, rule);
            return (
              <div
                key={key}
                id={'setup-' + key}
                className="scroll-mt-28 space-y-2 border-t py-4 text-sm leading-6 [overflow-wrap:anywhere]"
              >
                <h3 className="font-bold">
                  {features[key].name} · {status}
                </h3>
                <p>{instructions}</p>
                {rule.responseHours && (
                  <p>
                    Time to reply · {rule.responseHours}{' '}
                    {rule.responseHours === 1 ? 'hour' : 'hours'}
                  </p>
                )}
                <SetupFacts feature={key} setup={setup} now={now} />
                {setting.planned && (
                  <p>Next change · {taskTime(setting.planned.at)} Nepal time</p>
                )}
                {['on', 'selected'].includes(rule.mode) &&
                  access.status === 'Unavailable' && (
                    <p className="rounded-lg bg-[#fff5df] p-3 text-[#61430d]">
                      Blocked. {access.detail}
                    </p>
                  )}
                {note && (
                  <p className="rounded-lg bg-[#fff5df] p-3 text-[#61430d]">
                    {note}
                  </p>
                )}
                {parents.length > 0 && (
                  <p className="pt-1 text-[#465573]">Also needed</p>
                )}
                {parents.map((parent) => {
                  const mode = currentSetting(panel.settings[parent], now).rule
                    .mode;
                  return (
                    <button
                      key={parent}
                      type="button"
                      onClick={() => open(parent)}
                      className="block min-h-11 text-left font-semibold underline"
                    >
                      {features[parent].name} ·{' '}
                      {
                        {
                          on: 'On',
                          off: 'Off',
                          paused: 'Paused',
                          selected: 'Selected shops',
                        }[mode]
                      }
                    </button>
                  );
                })}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="min-h-11 rounded-lg bg-[#14213d] px-4 font-semibold text-white"
                    onClick={() => open(key)}
                  >
                    Manage<span className="sr-only"> {features[key].name}</span>
                  </button>
                  {link && (
                    <Link
                      className="inline-flex min-h-11 items-center px-2 font-semibold underline"
                      href={link[1]}
                    >
                      {link[0]}
                    </Link>
                  )}
                  {(key === 'conversionPayments' ||
                    key === 'orderAdjustments') && (
                    <Link
                      className="inline-flex min-h-11 items-center px-2 underline"
                      href="/admin/business-settings"
                    >
                      Bank accounts
                    </Link>
                  )}
                  {key === 'combinedShipping' && (
                    <Link
                      className="inline-flex min-h-11 items-center px-2 underline"
                      href="/admin/orders/delivery-partners"
                    >
                      Delivery partners
                    </Link>
                  )}
                  {key === 'warehouseInventory' && (
                    <Link
                      className="inline-flex min-h-11 items-center px-2 underline"
                      href="/admin/orders/inventory#station"
                    >
                      Print and scan a sample
                    </Link>
                  )}
                  {key === 'warehouseInventory' && (
                    <Link
                      className="inline-flex min-h-11 items-center px-2 underline"
                      href="/admin/orders/custody"
                    >
                      Sites and bins
                    </Link>
                  )}
                </div>
              </div>
            );
          })}
        </details>
      ))}
      {!groupsShown.length && !showChecks && (
        <p>No setup tasks match. Try a different word.</p>
      )}
    </section>
  );
}
