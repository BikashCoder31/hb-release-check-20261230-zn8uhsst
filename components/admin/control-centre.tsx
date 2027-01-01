'use client';

import Link from 'next/link';
import { ReviewSettingsFields, ReviewSettingsSummary } from './review-settings';
import { CartSettingsFields, CartSettingsSummary } from './cart-settings';
import { RecipientIdeaFields, RecipientIdeaPreview } from './recipient-ideas';
import { CatalogDisplayFields, CatalogDisplayPreview } from './catalog-display';
import { FulfilmentEditor } from './fulfilment-fields';
import { fulfilmentSummary } from '@/lib/control-centre/packing';
import {
  isIllustration,
  packingIllustrations,
} from '@/lib/control-centre/packing-examples';
import { PackingIllustration } from '@/components/orders/packing-illustration';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ArrowUpRight,
  CalendarClock,
  ChevronDown,
  Search,
  Star,
  X,
} from 'lucide-react';
import { taskTime } from '@/lib/admin/task-time';
import {
  AnalyticsSettingsLink,
  SetupChecks,
  SetupFacts,
  setupNote,
  type OperationsSetup,
} from './operations-setup';
import { ControlUsage } from './control-usage';
import { SpeedOverview, SpeedSettings } from './performance-settings';
import { speedSummary } from '@/lib/performance/options';
import { audience, ControlPreview } from './control-preview';
import { nepalDateTimeInput, parseNepalDateTime } from '@/lib/commission/rates';
import { examples } from '@/lib/control-centre/examples';
import { isExtended, returnTimes, standardWindows, windowFields } from '@/lib/returns/windows';
import {
  affectedShops,
  controlDependencies,
  controlStatus,
  usesVisitCounts,
} from '@/lib/control-centre/operational-status';
import { directory, updateNames } from '@/lib/control-centre/directory';
import { sellerMenuChoices, sellerMenuKeys } from '@/lib/sellers/account-shortcuts';
import {
  hasResponseWindow,
  requiresReview,
  needsConfirmation,
  currentSetting,
  type GiftOptions,
  bankReminderTimes,
  type BankReminderTime,
  features,
  featureKeys,
  initialRule,
  parseRule,
  type Feature,
  type Panel,
  type Rule,
  type Setting,
} from '@/lib/control-centre/features';
import { ACTOR_INTENT_HEADER } from '@/lib/http/actor-intent';

const field =
  'block min-h-11 w-full min-w-0 rounded-lg border border-[#c6beb0] bg-white px-3 py-2 text-base font-normal';
const action =
  'inline-flex min-h-11 items-center justify-center rounded-lg border border-[#d7cbbb] bg-white px-4 py-2 text-sm font-semibold disabled:opacity-60';
const primary =
  'min-h-11 rounded-lg bg-[#a8232e] px-5 py-2 text-sm font-semibold text-white disabled:opacity-60';
const modes = {
  on: 'On',
  off: 'Off',
  paused: 'Paused',
  selected: 'Selected shops',
};
const tone = {
  on: 'bg-[#e0f1e7] text-[#1b583c]',
  off: 'bg-[#eeeeee] text-[#474747]',
  paused: 'bg-[#fcebc4] text-[#74440a]',
  selected: 'bg-[#e7edf9] text-[#284883]',
};
const views = [
  'Features',
  'Check setup',
  'Usage and costs',
  'Favourites',
  'Recent',
  'Approvals',
  'Scheduled',
  'Preview',
  'Check a shop',
  'History',
  'All settings',
  'Emergency',
] as const;
const emergency: Feature[] = [
  'orders',
  'returnExtensions',
  'deliverySubsidy',
  'ncmWeights',
  'bulkBooking',
  'packingPhotos',
  'assistedPacking',
  'warehouseBilling',
  'opening',
  'reviews',
  'prices',
  'makerRequests',
  'upgradeAssistance',
  'sellerConversion',
  'conversionAssistance',
  'conversionPayments',
  'orderAdjustments',
  'warehouseInventory',
  'customProduction',
  'combinedShipping',
  'proofMaintenance',
  'reviewRewards',
];
type Categories = readonly {
  id: string;
  nameEn: string;
  nameNe?: string | null;
}[];
type View = (typeof views)[number];
function describe(rule: Rule) {
  return rule.mode === 'selected'
    ? rule.shops.length + (rule.shops.length === 1 ? ' shop' : ' shops')
    : modes[rule.mode];
}
function summary(key: Feature, rule: Rule) {
  return rule.mode === 'on' || rule.mode === 'selected'
    ? features[key].on
    : features[key].off;
}
function timing(setting: Setting) {
  return setting.planned
    ? describe(setting.planned.rule) +
        ' from ' +
        taskTime(setting.planned.at) +
        ' Nepal time'
    : '';
}

function hasRuleDetails(rule: Rule) {
  return (
    rule.shops.length > 0 ||
    rule.checks.length > 0 ||
    Object.keys(rule).some((key) => !['mode', 'shops', 'checks'].includes(key))
  );
}

function RuleDetails({
  rule,
  categories,
  shops,
}: {
  rule: Rule;
  categories: Categories;
  shops: Panel['shops'];
}) {
  return (
    <>
      {!!rule.shops.length && (
        <p>
          {rule.shops
            .map(
              (id) =>
                shops.find((shop) => shop.id === id)?.name ??
                'Missing shop · ' + id,
            )
            .join(', ')}
        </p>
      )}
      {rule.recoveryDays && (
        <p>
          Recently removed for {rule.recoveryDays}{' '}
          {rule.recoveryDays === 1 ? 'day' : 'days'}
        </p>
      )}
      {rule.speed && rule.mode==='on' && <p>{speedSummary(rule.speed)}</p>}
      {rule.bankReminderTime && <p>Start reminders · {bankReminderTimes[rule.bankReminderTime]}</p>}
      {rule.sellerMenu && <p>Seller menu · {rule.sellerMenu.length
        ? rule.sellerMenu.map(key => sellerMenuChoices[key]).join(', ')
        : 'Account security and sign out only'}</p>}
      {rule.gift && (
        <div className="mt-2 space-y-1">
          <p>
            {rule.gift.title} · <span lang="ne">{rule.gift.nepali}</span>
          </p>
          <p>
            {rule.gift.budgets
              ? 'Up to Rs ' + rule.gift.budgets
              : 'No budget buttons'}
          </p>
          <p>
            {rule.gift.readyDays
              ? 'Suggest ready items within ' + rule.gift.readyDays + ' days'
              : 'No date suggestion'}
          </p>
        </div>
      )}
      {!!rule.checks.length && (
        <ol className="ml-4 list-decimal">
          {rule.checks.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      )}
      {rule.extraSteps?.map((step) => (
        <p key={step.text}>
          <strong>
            {!step.categoryId
              ? 'All items'
              : (categories.find((c) => c.id === step.categoryId)?.nameEn ??
                'Unavailable category')}
          </strong>{' '}
          · {step.text} · {step.optional ? 'Optional' : 'Required'}
        </p>
      ))}
      <ReviewSettingsSummary rule={rule} />
      {rule.packingExamples?.map(({ step, illustration }) => (
        <p key={step} className="wrap-anywhere">
          <strong>
            Illustration · {packingIllustrations[illustration].title}
          </strong>{' '}
          for “{step}”
        </p>
      ))}
      {rule.allowMultiShop !== undefined && (
        <p>
          {rule.allowMultiShop
            ? 'Include quantity changes for one parcel in a cash order from several shops. Other parcels keep their order number. Check both totals before confirming.'
            : 'Only allow changes to orders from one shop. Buyers and staff can still close earlier requests.'}
        </p>
      )}
      <CartSettingsSummary rule={rule} />
      <CatalogDisplayPreview rule={rule} />
      {rule.recipientIdeas && (
        <RecipientIdeaPreview value={rule.recipientIdeas} />
      )}
      {fulfilmentSummary(rule, categories) && (
        <p className="break-words">{fulfilmentSummary(rule, categories)}</p>
      )}
      {rule.storageFeePaisa !== undefined && (
        <p>
          {rule.storageFeePaisa === 0
            ? 'Free storage'
            : 'Rs ' + (rule.storageFeePaisa / 100).toFixed(2) + ' per lot'}
        </p>
      )}
      {rule.superAdminOnly !== undefined ? (
        <p>
          Up to {rule.batchLimit} pickups ·{' '}
          {rule.superAdminOnly ? 'Super Admin only' : 'Staff with order access'}
        </p>
      ) : rule.batchLimit ? (
        <p>Up to {rule.batchLimit} parcels at once</p>
      ) : null}
      <StandardDetails rule={rule} />
    </>
  );
}

function RuleComparison({
  before,
  after,
  beforeLabel,
  afterLabel,
  categories,
  shops,
}: {
  before: Rule;
  after: Rule;
  beforeLabel: string;
  afterLabel: string;
  categories: Categories;
  shops: Panel['shops'];
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {[before, after].map((rule, index) => (
        <div
          key={index}
          className="min-w-0 wrap-anywhere rounded-xl border bg-white p-3"
        >
          <p>{index === 0 ? beforeLabel : afterLabel}</p>
          <p className="text-base font-bold">{describe(rule)}</p>
          <RuleDetails rule={rule} categories={categories} shops={shops} />
        </div>
      ))}
    </div>
  );
}
function StandardDetails({ rule }: { rule: Rule }) {
  if (rule.returnWindows)
    return (
      <div className="space-y-1">
        <p>{returnTimes(rule.mode === 'on' ? rule.returnWindows : standardWindows)}</p>
        {rule.mode !== 'on' && isExtended(rule.returnWindows) && (
          <p>Saved for later · {rule.returnWindows.generalRequestWindowDays} days, {rule.returnWindows.sealedGoodsWindowDays} sealed, {rule.returnWindows.deliveryDamageEvidenceWindowHours} hours for damage</p>
        )}
        <p>Longer times may delay review points. Sellers may be paid before a return.</p>
      </div>
    );
  if (rule.responseHours)
    return (
      <p>
        Time to reply · {rule.responseHours}{' '}
        {rule.responseHours === 1 ? 'hour' : 'hours'}
      </p>
    );
  if (!rule.reviewPoints) return null;
  return (
    <p className="text-sm">
      {rule.reviewPoints} points per review · {rule.reviewDailyPoints} per day ·{' '}
      {rule.reviewTotalPoints} in total
      <br />
      {taskTime(rule.reviewStartsAt!)} to {taskTime(rule.reviewEndsAt!)} Nepal
      time
    </p>
  );
}

function ReviewFields({
  rule,
  change,
}: {
  rule: Rule;
  change: (rule: Rule) => void;
}) {
  const [issue, setIssue] = useState('');
  return (
    <fieldset className="space-y-3 rounded-xl border p-3">
      <legend className="font-bold">Review points</legend>
      <p>
        Any rating earns the same points. The buyer chooses whether to take
        part. The shared loyalty budget must cover the offer.
      </p>
      <Link href="/admin/loyalty" className="font-semibold underline">
        Check loyalty settings
      </Link>
      {(
        [
          ['reviewPoints', 'Points for one review'],
          ['reviewDailyPoints', 'Total points per Nepal day'],
          ['reviewTotalPoints', 'Total points for the offer'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="block">
          {label}
          <input
            type="number"
            min="1"
            max="2147483647"
            step="1"
            className={field}
            value={rule[key] ?? ''}
            onChange={(e) =>
              change({
                ...rule,
                [key]: e.target.value ? e.target.valueAsNumber : undefined,
              })
            }
          />
        </label>
      ))}
      {(
        [
          ['reviewStartsAt', 'Start earning points'],
          ['reviewEndsAt', 'Stop earning points'],
        ] as const
      ).map(([key, label]) => (
        <label key={key} className="block">
          {label} · Nepal time
          <input
            type="datetime-local"
            className={field}
            value={rule[key] ? nepalDateTimeInput(rule[key]) : ''}
            onChange={(e) => {
              try {
                change({
                  ...rule,
                  [key]: e.target.value
                    ? parseNepalDateTime(e.target.value)
                    : undefined,
                });
                setIssue('');
              } catch {
                change({ ...rule, [key]: undefined });
                setIssue('Check the date and time.');
              }
            }}
          />
        </label>
      ))}
      {issue && <p role="alert">{issue}</p>}
      <p>
        For example, give 5 points per review and allow up to 50 points a day
        from a total of 500.
      </p>
    </fieldset>
  );
}

function GiftFields({
  value,
  change,
}: {
  value: GiftOptions;
  change: (gift: GiftOptions) => void;
}) {
  return (
    <fieldset className="space-y-3 rounded-xl border p-3">
      <legend className="font-bold">Gift guide</legend>
      <label className="block">
        English name
        <input
          className={field}
          value={value.title}
          maxLength={60}
          onChange={(e) => change({ ...value, title: e.target.value })}
        />
      </label>
      <label className="block">
        Nepali name
        <input
          lang="ne"
          className={field}
          value={value.nepali}
          maxLength={60}
          onChange={(e) => change({ ...value, nepali: e.target.value })}
        />
      </label>
      <label className="block">
        Quick budgets in rupees
        <input
          className={field}
          maxLength={80}
          value={value.budgets}
          onChange={(e) => change({ ...value, budgets: e.target.value })}
        />
        <span className="block mt-1">
          Try 500, 1500, 3000. Enter up to five amounts. Leave blank to hide the
          buttons.
        </span>
      </label>
      <label className="block">
        Suggest ready items within this many days
        <input
          type="number"
          min="0"
          max="30"
          className={field}
          value={Number.isFinite(value.readyDays) ? value.readyDays : ''}
          onChange={(e) =>
            change({ ...value, readyDays: e.target.valueAsNumber })
          }
        />
        <span className="block mt-1">
          Use 0 to turn off the suggestion. Delivery dates still depend on the
          address.
        </span>
      </label>
    </fieldset>
  );
}

function watchPins(notify: () => void) {
  window.addEventListener('storage', notify);
  window.addEventListener('hb:pin-change', notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener('hb:pin-change', notify);
  };
}

function parsePins(raw: string): Feature[] {
  try {
    const saved = JSON.parse(raw);
    if (Array.isArray(saved))
      return featureKeys.filter((key) => saved.includes(key));
  } catch {
    /* Ignore an unreadable browser preference. */
  }
  return [];
}

export function ControlCentre({
  actor,
  initial,
  proofStatus,
  setup,
  initialUpdate,
  showSetup = false,
  showUsage = false,
  showDirectory = false,
  setupTask,
  categories = [],
}: {
  categories?: Categories;
  initialUpdate?: number;
  showSetup?: boolean;
  showUsage?: boolean;
  showDirectory?: boolean;
  setupTask?: Feature;
  setup?: OperationsSetup;
  proofStatus?: 'encrypted' | 'blocked' | 'local';
  actor: string;
  initial: Panel;
}) {
  const [panel, setPanel] = useState(initial);
  const [view, setView] = useState<View>(
    showSetup ? 'Check setup' : showUsage ? 'Usage and costs' : showDirectory ? 'All settings' : 'Features',
  );
  const [search, setSearch] = useState('');
  const [update, setUpdate] = useState(initialUpdate);
  const [filter, setFilter] = useState('all');
  const [day, setDay] = useState('');
  const [shopId, setShopId] = useState('');
  const [now, setNow] = useState(panel.now);
  const [message, setMessage] = useState('');
  const [edit, setEdit] = useState<{
    key: Feature;
    setting: Setting;
    restore?: Rule;
    urgent?: boolean;
  }>();
  const [localPins, setLocalPins] = useState<Feature[]>();
  const storage = 'hb:control-favourites:' + actor;
  const savedPins = useSyncExternalStore(
    watchPins,
    () => {
      try {
        return localStorage.getItem(storage) || '[]';
      } catch {
        return '[]';
      }
    },
    () => '[]',
  );
  const stars = localPins ?? parsePins(savedPins);
  useEffect(() => {
    const start = Date.now();
    const timer = setInterval(
      () => setNow(panel.now + Date.now() - start),
      10000,
    );
    return () => clearInterval(timer);
  }, [panel]);
  function pin(key: Feature) {
    const next = stars.includes(key)
      ? stars.filter((s) => s !== key)
      : [...stars, key];
    try {
      localStorage.setItem(storage, JSON.stringify(next));
      setLocalPins(undefined);
      window.dispatchEvent(new Event('hb:pin-change'));
    } catch {
      setLocalPins(next);
      setMessage('Favourites are saved for this visit only.');
    }
  }
  const terms = search.toLowerCase().trim().split(/\s+/);
  const matches = (s: string) =>
    terms.every((term) => s.toLowerCase().includes(term));
  const recent = [...new Set(panel.history.map((entry) => entry.key))].slice(
    0,
    8,
  );
  const selectedShop = panel.shops.find((shop) => shop.id === shopId);
  function availability(key: Feature, at = now) {
    return controlStatus(
      panel.settings,
      key,
      at,
      setup,
      view === 'Check a shop' ? selectedShop?.id : undefined,
    );
  }
  function badge(key: Feature) {
    const rule = currentSetting(panel.settings[key], now).rule;
    const { status } = availability(key);
    if (rule.mode === 'on' || rule.mode === 'selected') {
      if (status === 'Check setup')
        return { label: status, tone: tone.paused, filter: 'attention' };
      if (status === 'Unavailable')
        return { label: 'Blocked', tone: tone.paused, filter: 'attention' };
      if (status === 'Choose a shop' && rule.mode === 'on')
        return {
          label: 'Selected shops',
          tone: tone.selected,
          filter: 'selected',
        };
    }
    return { label: describe(rule), tone: tone[rule.mode], filter: rule.mode };
  }
  const featuresShown = featureKeys
    .filter((key) => {
      const f = features[key],
        setting = currentSetting(panel.settings[key], now);
      return (
        (!update || f.update === update) &&
        matches(
          [f.name, f.area, f.description, f.on, f.off, ...examples[key]].join(
            ' ',
          ),
        ) &&
        (view !== 'Favourites' || stars.includes(key)) &&
        (view !== 'Recent' || recent.includes(key)) &&
        (view !== 'Emergency' || emergency.includes(key)) &&
        (view !== 'Check a shop' || (f.shops && !!selectedShop)) &&
        (view !== 'Scheduled' ||
          (setting.planned &&
            (!day ||
              nepalDateTimeInput(setting.planned.at).slice(0, 10) === day))) &&
        (filter === 'all' || badge(key).filter === filter)
      );
    })
    .sort((a, b) =>
      view === 'Recent'
        ? recent.indexOf(a) - recent.indexOf(b)
        : view === 'Emergency'
          ? emergency.indexOf(a) - emergency.indexOf(b)
          : view === 'Scheduled'
            ? (panel.settings[a].planned?.at ?? 0) -
              (panel.settings[b].planned?.at ?? 0)
            : Number(stars.includes(b)) - Number(stars.includes(a)),
    );
  const history = panel.history.filter((change) =>
    matches(
      [features[change.key].name, change.reason, change.actor,
        change.request?.reason, change.request?.actor].join(' '),
    ),
  );
  const groups = directory
    .filter((g) => !update || g.updates.includes(update))
    .map((g) => ({
      ...g,
      controls:
        view === 'All settings'
          ? featuresShown.filter((key) => features[key].area === g.area)
          : [],
      links: g.links.filter(([name, , keywords, updates]) =>
        (!update || updates.includes(update)) &&
        matches([g.area, name, keywords].join(' '))),
    }))
    .filter((g) => g.links.length || g.controls.length);
  const showLinks =
    view === 'All settings' ||
    (view === 'Features' && (!!search.trim() || !!update) && filter === 'all');
  const showFeatures = ![
    'Usage and costs',
    'Check setup',
    'Approvals',
    'All settings',
    'History',
    'Preview',
  ].includes(view);
  const waiting = panel.requests.filter((p) =>
    matches(
      [features[p.change.key].name, p.displayName, p.change.reason].join(' '),
    ),
  );
  function chooseUpdate(value?: number) {
    setUpdate(value);
    const url = new URL(window.location.href);
    if (url.pathname !== '/admin/control-centre') return;
    if (value) url.searchParams.set('update', String(value));
    else url.searchParams.delete('update');
    window.history.replaceState(window.history.state, '', url.toString());
  }
  function changeView(next: View) {
    const keepUpdate = next === 'Features' || next === 'All settings';
    if (!keepUpdate) setUpdate(undefined);
    setView(next);
    setDay('');
    setSearch('');
    setFilter('all');
    setMessage('');
    const url = new URL(window.location.href);
    if (url.pathname !== '/admin/control-centre') return;
    if (!keepUpdate) url.searchParams.delete('update');
    if (next === 'Check setup') url.searchParams.set('view', 'setup');
    else if (next === 'Usage and costs') url.searchParams.set('view', 'usage');
    else if (next === 'All settings') url.searchParams.set('view', 'settings');
    else url.searchParams.delete('view');
    url.searchParams.delete('task');
    url.hash = '';
    window.history.replaceState(window.history.state, '', url.toString());
  }
  function open(key: Feature, restore?: Rule, urgent = false) {
    setMessage('');
    setEdit({
      key,
      setting: currentSetting(panel.settings[key], now),
      restore,
      urgent,
    });
  }
  return (
    <section
      aria-label="Control Centre"
      className="min-w-0 space-y-5 [overflow-wrap:anywhere] text-[#14213d]"
    >
      <p className="max-w-2xl text-sm leading-6 text-[#465573]">
        Choose who can use a feature. Search all settings for fees, couriers,
        team access and more.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-0 flex-[1_1_18rem]">
          <Search
            aria-hidden
            className="absolute left-3 top-3 size-5 text-[#5f6881]"
          />
          <input
            type="search"
            aria-label={view === 'History' ? 'Search changes' : 'Search settings'}
            placeholder={
              view === 'History' ? 'Search changes' : 'Search settings'
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={field + ' pl-10'}
          />
        </label>
        {(view === 'Features' || view === 'All settings') && (
          <label className="min-w-0 w-full sm:w-auto">
            <span className="sr-only">Filter by update</span>
            <select
              className={field}
              value={update ?? ''}
              onChange={(e) =>
                chooseUpdate(Number(e.target.value) || undefined)
              }
            >
              <option value="">All updates</option>
              {Object.entries(updateNames).map(([number, name]) => (
                <option key={number} value={number}>
                  Update {number} · {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {showFeatures && view !== 'Check a shop' && view !== 'Emergency' && (
          <label className="min-w-0 w-full sm:w-auto">
            <span className="sr-only">Feature status</span>
            <select
              value={filter}
              className={field}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="attention">Blocked or needs setup</option>
              {Object.entries(modes).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <fieldset
        className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-1 rounded-2xl bg-[#efe9de] p-1 sm:flex sm:flex-wrap sm:w-fit"
        aria-label="Control views"
      >
        {views.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={view === name}
            onClick={() => changeView(name)}
            className={
              'min-h-11 rounded-xl px-1 text-sm font-semibold sm:px-4 ' +
              (view === name
                ? 'bg-[#14213d] text-white'
                : 'text-[#465573] hover:bg-white')
            }
          >
            {name}
          </button>
        ))}
      </fieldset>
      {(view==='Features'||view==='All settings')&&update===14&&<SpeedOverview report={panel.speedReport}/>}
      {view !== 'Approvals' && !!panel.requests.length && (
        <button
          type="button"
          className={action}
          onClick={() => changeView('Approvals')}
        >
          Check pending changes · {panel.requests.length}
        </button>
      )}
      {view === 'Scheduled' && (
        <div className="rounded-xl bg-white border p-4 space-y-3">
          <h2 className="font-bold">Feature calendar · Nepal time</h2>
          <label className="block max-w-xs text-sm font-semibold">
            Changes on this date
            <input
              type="date"
              className={field}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className={action} type="button" onClick={() => setDay('')}>
              All dates
            </button>
            {[
              ...new Set(
                featureKeys.flatMap((key) => {
                  const next = currentSetting(panel.settings[key], now).planned;
                  return next ? [nepalDateTimeInput(next.at).slice(0, 10)] : [];
                }),
              ),
            ]
              .sort()
              .map((date) => (
                <button
                  key={date}
                  className={action}
                  type="button"
                  aria-pressed={day === date}
                  onClick={() => setDay(date)}
                >
                  {date}
                </button>
              ))}
          </div>
          <p className="text-sm">
            Only saved feature changes appear here. Open Approvals to check
            requests waiting for a decision.
          </p>
        </div>
      )}
      {view === 'Preview' && (
        <ControlPreview
          panel={panel}
          now={now}
          proofStatus={proofStatus}
          setup={setup}
          matches={matches}
        />
      )}
      {view === 'Usage and costs' && (
        <ControlUsage
          loadedAt={initial.now}
          panel={panel}
          setup={setup}
          matches={matches}
          manage={open}
        />
      )}
      {view === 'Check setup' && (
        <SetupChecks
          task={setupTask}
          panel={panel}
          setup={setup}
          matches={matches}
          now={now}
          open={open}
        />
      )}
      {view === 'Recent' && (
        <p className="text-sm">
          The last eight features changed by your team. Open History for the
          reasons.
        </p>
      )}
      {view === 'Check a shop' && (
        <div className="space-y-2 rounded-xl border bg-white p-4">
          <label className="block font-semibold">
            Choose a shop
            <select
              className={field + ' mt-2'}
              value={shopId}
              onChange={(e) => setShopId(e.target.value)}
            >
              <option value="">Select a shop</option>
              {panel.shops.map((shop) => (
                <option key={shop.id} value={shop.id}>
                  {shop.name} · {shop.id}
                </option>
              ))}
            </select>
          </label>
          <p className="text-sm">
            Check the rules for this shop. The seller still needs the right
            access and approvals. This view makes no changes.
          </p>
        </div>
      )}
      {view === 'Emergency' && (
        <div className="space-y-3 rounded-xl border border-[#e6c088] bg-[#fff5df] p-4 text-sm leading-6">
          <h2 className="text-base font-bold">Pause new work</h2>
          <p>
            Choose what needs to stop. Review the effect and add a reason before
            you confirm. Open orders and payments stay available. A pause
            replaces any planned change for that feature.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/runtime-controls" className={action}>
              Shop maintenance
            </Link>
            <Link href="/admin/system-health/incidents" className={action}>
              Report a problem
            </Link>
          </div>
        </div>
      )}
      {message && (
        <output className="block rounded-xl bg-[#e0f1e7] p-4 font-semibold text-[#1b583c]">
          {message}
        </output>
      )}
      {showFeatures && (
        <div className="space-y-3">
          {featuresShown.map((key) => {
            const feature = features[key],
              setting = currentSetting(panel.settings[key], now),
              access = availability(key),
              status = badge(key);
            return (
              <article
                key={key}
                className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-[#e2d6c5] bg-white px-4 py-3 sm:px-5 sm:py-4"
              >
                <div className="min-w-0 flex-[1_1_23rem]">
                  <p className="text-sm text-[#675c4b]">{feature.area}</p>
                  <h2 className="mt-1 flex flex-wrap items-center gap-2 text-base font-bold">
                    {feature.name}
                    <span
                      className={
                        'rounded-full px-2.5 py-1 text-sm font-semibold ' +
                        status.tone
                      }
                    >
                      {status.label}
                    </span>
                  </h2>
                  <p className="mt-1 max-w-2xl text-sm leading-6 text-[#465573]">
                    {feature.description}
                  </p>
                  {key==='websitePerformance' && update!==14 && <Link prefetch={false} className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4" href="/admin/control-centre?update=14">See speed checks</Link>}
                  {['on', 'selected'].includes(setting.rule.mode) &&
                    (access.parent ||
                      ['Unavailable', 'Check setup'].includes(
                        access.status,
                      )) && (
                      <p className="mt-2 rounded-lg bg-[#fff5df] px-3 py-2 text-sm">
                        {access.detail}{' '}
                        {access.status === 'Check setup' && usesVisitCounts(key) && (
                          <AnalyticsSettingsLink />
                        )}
                        {access.parent && (
                          <button
                            type="button"
                            className="min-h-11 font-semibold underline"
                            onClick={() => open(access.parent!)}
                          >
                            Check {features[access.parent].name}
                          </button>
                        )}
                      </p>
                    )}
                  {view === 'Check a shop' && selectedShop && (
                    <p className="mt-2 text-sm font-semibold">
                      {access.status === 'Unavailable' ? 'Off' : access.status}{' '}
                      for {selectedShop.name}
                      {setting.planned && (
                        <>
                          {' '}
                          · {
                            availability(key, setting.planned.at).status
                          } from{' '}
                          {taskTime(setting.planned.at)} Nepal time
                        </>
                      )}
                    </p>
                  )}
                  {view !== 'Check a shop' && setting.planned && (
                    <p className="mt-1 flex items-start gap-2 text-sm font-semibold">
                      <CalendarClock className="size-5 shrink-0" />
                      {timing(setting)}
                    </p>
                  )}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <button
                    className="grid size-11 place-items-center"
                    type="button"
                    aria-label={'Favourite ' + feature.name}
                    aria-pressed={stars.includes(key)}
                    onClick={() => pin(key)}
                  >
                    <Star
                      className={
                        'size-5 ' +
                        (stars.includes(key)
                          ? 'fill-[#ffc676] text-[#805119]'
                          : 'text-[#665d54]')
                      }
                    />
                  </button>
                  {view === 'Emergency' &&
                  (setting.rule.mode === 'on' ||
                    setting.rule.mode === 'selected' ||
                    setting.planned) ? (
                    <button
                      type="button"
                      className={action}
                      aria-label={'Review pause for ' + feature.name}
                      onClick={() =>
                        open(
                          key,
                          { ...setting.rule, mode: 'paused', shops: [] },
                          true,
                        )
                      }
                    >
                      Review pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={action}
                      aria-label={'Manage ' + feature.name}
                      onClick={() => open(key)}
                    >
                      Manage
                    </button>
                  )}
                </div>
              </article>
            );
          })}
          {!featuresShown.length && !(showLinks && groups.length) && (
            <p className="py-4">
              {view === 'Check a shop' && !selectedShop
                ? 'Choose a shop above to see its settings.'
                : view === 'Recent' && !recent.length
                  ? 'No features have changed yet.'
                  : view === 'Favourites'
                    ? 'Use the star beside a feature to find it here.'
                    : view === 'Scheduled'
                      ? 'No matching changes are scheduled.'
                      : 'No features match. Try another word or status.'}
            </p>
          )}
        </div>
      )}
      {showLinks && (
        <div>
          <h2 className="mb-3 font-semibold">
            {view === 'All settings'
              ? 'Settings by area'
              : 'Related settings and tools'}
          </h2>
          <div className="grid items-start gap-3 lg:grid-cols-2">
            {groups.map((group) => (
              <details
                key={group.area}
                open={!!search.trim() || (view === 'All settings' && !!update)}
                className="min-w-0 rounded-xl border border-[#e2d6c5] bg-white px-4"
              >
                <summary className="flex min-h-14 cursor-pointer items-center justify-between gap-2 py-2 font-semibold">
                  {group.area}
                  <ChevronDown className="size-4 shrink-0" />
                </summary>
                {group.controls.map((key) => (
                  <button
                    type="button"
                    key={key}
                    onClick={() => open(key)}
                    className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t py-2 text-left text-sm font-semibold"
                  >
                    {features[key].name}
                    <span
                      className={
                        'max-w-full rounded-full px-2.5 py-1 ' + badge(key).tone
                      }
                    >
                      {badge(key).label}
                    </span>
                  </button>
                ))}
                {(['settings', 'work'] as const).map((kind) => {
                  const links = group.links.filter((link) => (link[4] ?? 'settings') === kind);
                  if (!links.length) return null;
                  return <div key={kind}>
                  <h3 className="border-t pt-3 pb-1 text-sm font-semibold text-[#465573]">
                    {kind === 'work' ? 'Daily work and reports' : 'Other settings'}
                  </h3>
                  {links.map(([name, href]) => (
                  <Link
                    key={href}
                    href={href}
                    className="flex min-h-11 items-center justify-between gap-2 border-t py-2 text-sm font-semibold text-[#8b1b26]"
                  >
                    {name}
                    <ArrowUpRight className="size-4 shrink-0" />
                  </Link>
                  ))}
                  </div>;
                })}
              </details>
            ))}
          </div>
          {!groups.length && <p>No other settings match.</p>}
        </div>
      )}
      {view === 'Approvals' && (
        <section className="space-y-3" aria-label="Feature approvals">
          <h2 className="font-bold">Changes waiting for approval</h2>
          <p className="text-sm">
            Each request lasts up to one day. If the setting changes first,
            check it again and send a new request. Times are shown in Nepal
            time.
          </p>
          {!waiting.length && (
            <p>
              {search
                ? 'No requests match your search.'
                : 'No changes need a decision.'}
            </p>
          )}
          {waiting.map((request) => (
            <Approval
              categories={categories}
              setup={setup}
              key={request.id}
              request={request}
              actor={actor}
              panel={panel}
              now={now}
              saved={(data, notice) => {
                setPanel(data);
                setNow(data.now);
                setMessage(notice);
              }}
            />
          ))}
        </section>
      )}
      {view === 'History' && (
        <div className="space-y-3">
          <p className="text-sm">
            Latest 80 feature changes in Nepal time.{' '}
            <Link className="underline" href="/admin/activity">
              Open full activity history
            </Link>
          </p>
          {history.map((change, i) => (
            <article
              key={i}
              className="space-y-2 wrap-anywhere rounded-xl border bg-white p-4 text-sm"
            >
              <h2 className="text-base font-bold">
                {features[change.key].name}
              </h2>
              {change.request ? (
                <div className="space-y-2">
                  <p>
                    <strong>Requested by {change.request.actor}</strong> ·{' '}
                    {taskTime(change.request.at)}<br />
                    {change.request.reason}
                  </p>
                  <p>
                    <strong>Approved by {change.actor}</strong> ·{' '}
                    {taskTime(change.at)}<br />
                    {change.reason}
                  </p>
                </div>
              ) : (
                <p>{taskTime(change.at)} · {change.actor}</p>
              )}
              <p>
                {describe(change.before)} → {describe(change.after)}
                {change.starts
                  ? (change.cancelled
                      ? ' · Cancelled before '
                      : ' scheduled for ') + taskTime(change.starts)
                  : ''}
              </p>
              {change.replaced && (
                <div className="space-y-2 wrap-anywhere rounded-lg border p-3">
                  <p>
                    <strong>Cancelled schedule</strong> ·{' '}
                    {describe(change.replaced.rule)} ·{' '}
                    {taskTime(change.replaced.at)} Nepal time
                  </p>
                  <RuleDetails
                    rule={change.replaced.rule}
                    categories={categories}
                    shops={panel.shops}
                  />
                  <p>To schedule this choice again, choose a new start time.</p>
                  <button
                    type="button"
                    className={action}
                    onClick={() => open(change.key, change.replaced!.rule)}
                  >
                    Review cancelled choice
                  </button>
                </div>
              )}
              {(hasRuleDetails(change.before) ||
                hasRuleDetails(change.after)) && (
                <details>
                  <summary className="min-h-11 cursor-pointer py-3 font-semibold">
                    Compare settings
                  </summary>
                  <RuleComparison
                    before={change.before}
                    after={change.after}
                    beforeLabel="Before"
                    afterLabel={change.starts ? 'Scheduled choice' : 'After'}
                    categories={categories}
                    shops={panel.shops}
                  />
                </details>
              )}
              {!change.request && <p>{change.reason}</p>}
              <button
                type="button"
                className={action}
                onClick={() => open(change.key, change.before)}
              >
                Review previous settings
              </button>
            </article>
          ))}
          {!history.length && <p>No matching changes.</p>}
        </div>
      )}
      {edit && (
        <Editor
          setup={setup}
          categories={categories}
          actor={actor}
          name={edit.key}
          now={now}
          setting={edit.setting}
          restore={edit.restore}
          urgent={edit.urgent}
          panel={panel}
          close={() => setEdit(undefined)}
          saved={(next, notice) => {
            setEdit(undefined);
            setPanel(next);
            setNow(next.now);
            setMessage(notice);
          }}
        />
      )}
    </section>
  );
}

function impact(
  panel: Panel,
  name: Feature,
  rule: Rule,
  at: number,
  setup?: OperationsSetup,
) {
  if(name==='websitePerformance')return 'All shops. New requests use the saved settings. Existing orders, payments and original files stay as they are. Already saved copies may stay in browsers until they expire.';
  if(name==='earlyBankDetails')return 'Both seller types. Changing this never cancels an application or a bank review. Every payout still needs a verified account.';
  if(name==='bankReminders')return 'Sellers see the latest reminder when they open Today. We only ask if they can add an account. Existing payments stay as they are.';
  if(name==='bankProofRemoval')return 'Only first submissions still waiting for a check. We keep the review history. Sellers can add a new file in Earnings.';
  if (name === 'sellerAccountMenu')
    return 'Both types of seller see changes when they reopen the menu. Reload Seller Studio to see a new menu button. Existing work, bank checks and staff permissions stay the same.';
  if (name === 'orders')
    return (
      'Orders already in progress stay open. Current count · ' +
      panel.volume.openOrders
    );
  if (name === 'returnExtensions')
    return `New orders only · All shops (${panel.shops.length}). Open orders (${panel.volume.openOrders}) keep their times, even if replaced.`;
  if (name === 'reviews')
    return (
      'Existing reviews stay saved. Current count · ' + panel.volume.reviews
    );
  if (name === 'staffShortcuts')
    return 'Active staff accounts · ' + panel.volume.staff;
  if (name === 'approvalCentre')
    return 'Only Super Admin sees this summary. Approval rules stay the same.';
  if (name === 'reviewHandovers')
    return 'Only staff who can already open a task can take it. Their permissions stay the same.';
  if (name === 'twoStepSetup')
    return 'This only changes optional setup. Required sign-in checks and recovery still work.';
  if (name === 'registrationWithdrawal')
    return 'Only open applications can change. Verified files and bank records stay locked. Turning this back on lets applicants request removal again.';
  if (name === 'accountProtection')
    return 'Only the links in My account change. People can still open their security and privacy settings.';
  if (name === 'proofMaintenance')
    return 'Only Super Admin can use this tool. You can check and approve each copy yourself.';
  if (!features[name].shops)
    return 'Who uses this · ' + audience[name].join(' · ');
  const { changed, packing } = affectedShops(panel, name, rule, at, setup);
  return (
    'Shop settings affected · ' +
    changed +
    ' of ' +
    panel.shops.length +
    (name === 'packing'
      ? ' · Orders being packed in those shops · ' + packing
      : '')
  );
}

function Editor({
  now,
  setup,
  categories,
  actor,
  name,
  setting,
  restore,
  urgent,
  panel,
  close,
  saved,
}: {
  actor: string;
  categories: Categories;
  setup?: OperationsSetup;
  name: Feature;
  now: number;
  setting: Setting;
  restore?: Rule;
  urgent?: boolean;
  panel: Panel;
  close: () => void;
  saved: (panel: Panel, message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const feature = features[name];
  const [rule, setRule] = useState(
    restore ?? setting.planned?.rule ?? setting.rule,
  );
  const [feeText, setFeeText] = useState(
    String((rule.storageFeePaisa ?? 0) / 100),
  );
  function applyRule(next: Rule) {
    setRule(next);
    setFeeText(String((next.storageFeePaisa ?? 0) / 100));
    setError('');
  }
  const presets = panel.history
    .filter((change) => change.key === name)
    .filter(
      (item, index, all) =>
        all.findIndex(
          (other) => JSON.stringify(other.after) === JSON.stringify(item.after),
        ) === index,
    )
    .slice(0, 5);
  const [reason, setReason] = useState('');
  const [when, setWhen] = useState('');
  const [term, setTerm] = useState('');
  const [preview, setPreview] = useState<{
    rule: Rule;
    starts: number | null;
  }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Close before React removes the dialog so focus returns to its opener.
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  function review() {
    setError('');
    try {
      const next = parseRule(name, rule);
      const starts = when ? parseNepalDateTime(when) : null;
      if (starts !== null && starts <= panel.now)
        throw new RangeError('Choose a future time.');
      if (!reason.trim())
        throw new RangeError('Give a reason so your team knows what changed.');
      if (
        !setting.planned &&
        JSON.stringify(next) === JSON.stringify(setting.rule)
      )
        throw new RangeError('Choose a change before saving.');
      setPreview({ rule: next, starts });
      dialog.current?.scrollTo(0, 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check your settings.');
    }
  }
  const warning = setupNote(
    name,
    setup,
    preview?.starts ?? panel.now,
    preview?.rule,
  );
  const blocked =
    !!warning && !!preview && ['on', 'selected'].includes(preview.rule.mode);
  const protectedChange =
    preview && needsConfirmation(name, preview.rule, preview.starts);
  const forReview =
    !!preview &&
    requiresReview(name, preview.rule, preview.starts, panel.secondReviewer);
  async function confirm() {
    if (!preview || busy || blocked) return;
    setBusy(true);
    setError('');
    try {
      const result = await fetch('/api/admin/control-centre', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [ACTOR_INTENT_HEADER]: actor,
        },
        body: JSON.stringify({
          key: name,
          revision: setting.revision,
          currentStart: setting.planned?.at ?? null,
          reason,
          ...preview,
          ...(protectedChange
            ? {
                password: password.current?.value,
                expectsReview: forReview,
              }
            : {}),
        }),
      });
      const next = (await result.json()) as Panel & { error?: string };
      if (!result.ok) {
        setError(next.error || 'Refresh to check the latest settings.');
        return;
      }
      if (
        forReview &&
        next.requests?.some((p) => p.actor === actor && p.change.key === name)
      ) {
        saved(
          next,
          feature.name +
            ' sent for review. Open Approvals to check and approve it yourself. The current setting stays in place until approval.',
        );
        return;
      }
      if (!next?.settings?.[name]?.revision)
        throw new Error('Missing change confirmation.');
      saved(
        next,
        feature.name +
          (preview.starts
            ? ' scheduled for ' + taskTime(preview.starts) + ' Nepal time.'
            : ' saved. ' + describe(preview.rule) + '.'),
      );
    } catch {
      setError(
        'We could not confirm this change. Refresh and check the history before trying again.',
      );
    } finally {
      if (password.current) password.current.value = '';
      setBusy(false);
    }
  }
  const choices = panel.shops
    .filter(
      (shop) =>
        rule.shops.includes(shop.id) ||
        shop.name.toLowerCase().includes(term.toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(rule.shops.includes(b.id)) - Number(rule.shops.includes(a.id)),
    )
    .slice(0, 100);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="control-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-xl overflow-y-auto rounded-2xl bg-[#fffdf9] p-4 text-[#14213d] shadow-xl backdrop:bg-[#14213d]/50 sm:p-6"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <p className="text-sm text-[#675c4b]">
            {preview
              ? 'Check your change'
              : urgent
                ? 'Review an immediate pause'
                : restore
                  ? 'Restore previous settings'
                  : feature.area}
          </p>
          <h2 className="mt-1 text-xl font-bold" id="control-title">
            {feature.name}
          </h2>
        </div>
        <button
          type="button"
          disabled={busy}
          className="grid size-11 shrink-0 place-items-center"
          aria-label="Close"
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="space-y-4 text-sm leading-6">
        <SetupFacts feature={name} setup={setup} now={panel.now} />
        {warning && <p className="rounded-lg bg-[#fff5df] p-3">{warning}</p>}
        {!preview && !urgent && (
          <details className="rounded-lg border bg-white px-3">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold">
              See an example · <span lang="ne">{examples[name][0]}</span>
            </summary>
            <p>{examples[name][1]}</p>
            <p className="pb-3 pt-1 text-base" lang="ne">
              {examples[name][2]}
            </p>
          </details>
        )}
        {setting.planned && (
          <div className="rounded-lg bg-[#fcebc4] p-3">
            <strong>{timing(setting)}</strong>
            <p>
              Saving replaces this schedule. Leave the time empty to apply your
              choice now.
            </p>
            {!preview && !urgent && (
              <button
                className="min-h-11 font-semibold underline"
                onClick={() => {
                  applyRule(setting.rule);
                  setWhen('');
                  setReason('Cancel scheduled change');
                }}
              >
                Keep current settings and cancel schedule
              </button>
            )}
          </div>
        )}
        {preview ? (
          <>
            <RuleComparison
              before={setting.rule}
              after={preview.rule}
              beforeLabel="Now"
              afterLabel={
                preview.starts
                  ? taskTime(preview.starts) + ' Nepal time'
                  : 'After saving'
              }
              categories={categories}
              shops={panel.shops}
            />
            <p>{summary(name, preview.rule)}</p>
            {controlDependencies(name).map((key) => (
              <p key={key}>
                Also needs <strong>{features[key].name}</strong> to be on for
                the same people.
              </p>
            ))}
            {featureKeys
              .filter((key) => controlDependencies(key).includes(name))
              .map((key) => (
                <p key={key}>
                  Where this is off, <strong>{features[key].name}</strong> will
                  also be unavailable.
                </p>
              ))}
            <p className="rounded-lg bg-[#e7edf9] px-3 py-2">
              {impact(panel, name, preview.rule, preview.starts ?? now, setup)}
              <span className="block text-xs text-[#465573]">
                As of {taskTime(panel.now)} Nepal time
              </span>
            </p>
            {preview.rule.mode === 'selected' && (
              <p>Outside the selected shops this feature will be off.</p>
            )}
            <p>
              <strong>Reason</strong> · {reason}
            </p>
            {protectedChange && !blocked && (
              <div className="rounded-xl bg-[#fff5df] p-3 space-y-2">
                <p>
                  {forReview
                    ? 'Enter your password to send this change. You can approve it yourself in Approvals. The current setting stays in place until approval.'
                    : 'Enter your password to save this change.'}
                </p>
                <label className="block font-semibold">
                  Your password
                  <input
                    ref={password}
                    type="password"
                    autoComplete="current-password"
                    className={field}
                  />
                </label>
              </div>
            )}
          </>
        ) : (
          <>
            {urgent ? (
              <p className="rounded-lg bg-[#fff5df] p-3">
                <strong>Pause now</strong> · {feature.off}
              </p>
            ) : (
              <>
                <label className="block font-semibold">
                  Availability
                  <select
                    className={field}
                    value={rule.mode}
                    onChange={(e) => {
                      const mode = e.target.value as Rule['mode'];
                      setRule({
                        ...(name === 'reviewRewards' && mode !== 'on'
                          ? setting.rule
                          : rule),
                        mode,
                        shops: mode === 'selected' ? rule.shops : [],
                      });
                    }}
                  >
                    {Object.entries(modes)
                      .filter(([mode]) => feature.shops || mode !== 'selected')
                      .map(([mode, label]) => (
                        <option key={mode} value={mode}>
                          {label}
                        </option>
                      ))}
                  </select>
                </label>
                <p>{summary(name, rule)}</p>
                {rule.mode === 'selected' && (
                  <div>
                    <input
                      type="search"
                      className={field}
                      aria-label="Find a shop"
                      value={term}
                      placeholder="Find a shop"
                      onChange={(e) => setTerm(e.target.value)}
                    />
                    <div className="max-h-44 overflow-y-auto">
                      {choices.map((shop) => (
                        <label
                          key={shop.id}
                          className="flex min-h-11 items-center gap-3 border-b py-2"
                        >
                          <input
                            className="size-5 shrink-0"
                            type="checkbox"
                            checked={rule.shops.includes(shop.id)}
                            onChange={(e) =>
                              setRule({
                                ...rule,
                                shops: e.target.checked
                                  ? [...rule.shops, shop.id]
                                  : rule.shops.filter((id) => id !== shop.id),
                              })
                            }
                          />
                          {shop.name}
                        </label>
                      ))}
                      {!choices.length && <p>No matching shops.</p>}
                    </div>
                    <p>
                      {rule.shops.length} selected · Search to narrow the first
                      100 results.
                    </p>
                  </div>
                )}
                {name === 'reviewRewards' && rule.mode === 'on' && (
                  <ReviewFields rule={rule} change={setRule} />
                )}
                {name === 'returnExtensions' && rule.mode === 'on' && (
                  <fieldset className="space-y-3 rounded-xl border p-3">
                    <legend className="font-bold">Time after delivery</legend>
                    <p>Choose longer times for new orders. Days follow the Nepal calendar. We still check late damage reports.</p>
                    {windowFields.map(([key, label, max]) => {
                      const windows = rule.returnWindows ?? standardWindows;
                      return (
                        <label key={key} className="block font-semibold">
                          {label} ({standardWindows[key]}–{max})
                          <input className={field} type="number" step={1} min={standardWindows[key]} max={max}
                            value={Number.isInteger(windows[key]) ? windows[key] : ''}
                            onChange={(e) => setRule({ ...rule, returnWindows: { ...windows, [key]: e.target.valueAsNumber } })} />
                        </label>
                      );
                    })}
                    {rule.returnWindows && !isExtended(rule.returnWindows) && <p>These are the standard times. Increase a number to give buyers more time.</p>}
                    <p>Give sealed items at least as much time. Longer times may delay review points. A seller may be paid before a return. Check <Link className="font-semibold underline" href="/admin/business-settings">payout settings</Link> first.</p>
                  </fieldset>
                )}
                {hasResponseWindow(name) && (
                  <div>
                    <label className="block font-semibold">
                      Hours to reply
                      <input
                        type="number"
                        className={field}
                        min={1}
                        max={24}
                        step={1}
                        value={
                          Number.isInteger(rule.responseHours)
                            ? rule.responseHours
                            : ''
                        }
                        onChange={(e) =>
                          setRule({
                            ...rule,
                            responseHours: e.target.valueAsNumber,
                          })
                        }
                      />
                    </label>
                    <p>
                      Choose 1 to 24 hours.{' '}
                      {name === 'customProduction'
                        ? 'New designs use this time for the shop to start once a buyer links the order. Existing offers keep their time.'
                        : 'New requests use this time for the shop and buyer to agree. Existing requests keep their deadlines.'}
                    </p>
                  </div>
                )}
                {name === 'orderAdjustments' && (
                  <div>
                    <label className="flex min-h-11 items-center gap-2 font-semibold">
                      <input
                        type="checkbox"
                        checked={rule.allowMultiShop ?? false}
                        onChange={(event) =>
                          setRule({
                            ...rule,
                            allowMultiShop: event.target.checked,
                          })
                        }
                      />
                      Include cash orders from several shops
                    </label>
                    <p>
                      A buyer can change the quantity in one eligible parcel
                      before packing. The shop must agree. The buyer sees both
                      totals and any new fees. If you turn this off, open
                      requests can still be withdrawn or declined.
                    </p>
                    <p lang="ne">
                      प्याकिङअघि एउटा पार्सलको सङ्ख्या बदल्न पसल र ग्राहक दुवै सहमत
                      हुनुपर्छ। ग्राहकले दुवै अर्डरको रकम र थप शुल्क देख्न सक्छन्।
                    </p>
                  </div>
                )}
                <ReviewSettingsFields
                  name={name}
                  rule={rule}
                  change={setRule}
                />
                <CartSettingsFields name={name} rule={rule} change={setRule} />
                <FulfilmentEditor
                  name={name}
                  rule={rule}
                  change={(partial) =>
                    setRule((old) => ({ ...old, ...partial }))
                  }
                  categories={categories}
                />
                <CatalogDisplayFields rule={rule} change={setRule} />
                {name === 'recipientIdeas' && rule.recipientIdeas && (
                  <RecipientIdeaFields
                    value={rule.recipientIdeas}
                    onChange={(recipientIdeas) =>
                      setRule({ ...rule, recipientIdeas })
                    }
                  />
                )}
                {name === 'warehouseBilling' && (
                  <label className="block font-semibold">
                    Storage fee per lot (Rs)
                    <input
                      type="number"
                      className={field}
                      min="0"
                      max="10000"
                      step="0.01"
                      value={feeText}
                      onChange={(e) => {
                        setFeeText(e.target.value);
                        setRule({
                          ...rule,
                          storageFeePaisa: /^\d+(?:\.\d{1,2})?$/.test(
                            e.target.value,
                          )
                            ? Math.round(e.target.valueAsNumber * 100)
                            : NaN,
                        });
                      }}
                    />
                    <span className="block font-normal">
                      Enter 0 for free storage. The seller must agree in
                      Earnings. No money is taken automatically.
                    </span>
                  </label>
                )}
                {name === 'bulkBooking' && (
                  <label className="flex gap-2 items-center min-h-11">
                    <input
                      type="checkbox"
                      checked={rule.superAdminOnly ?? false}
                      onChange={(e) =>
                        setRule({ ...rule, superAdminOnly: e.target.checked })
                      }
                    />
                    Only Super Admin can book several pickups
                  </label>
                )}
                {(name === 'bulkPacking' || name === 'bulkBooking') && (
                  <label className="block font-semibold">
                    {name === 'bulkBooking'
                      ? 'Most pickups to book at once'
                      : 'Most parcels to print at once'}
                    <input
                      className={field}
                      type="number"
                      min="2"
                      max="20"
                      value={
                        Number.isInteger(rule.batchLimit) ? rule.batchLimit : ''
                      }
                      onChange={(event) =>
                        setRule({
                          ...rule,
                          batchLimit: event.target.valueAsNumber,
                        })
                      }
                    />
                    <span className="block font-normal">
                      {name === 'bulkBooking'
                        ? 'Choose 2 to 20. Single bookings stay available.'
                        : 'Choose 2 to 20. A seller can still print one parcel at a time.'}
                    </span>
                  </label>
                )}
                {name === 'draftRemoval' && (
                  <label className="block font-semibold">
                    Days to show recently removed drafts
                    <input
                      className={field}
                      type="number"
                      min="1"
                      max="365"
                      value={
                        Number.isInteger(rule.recoveryDays)
                          ? rule.recoveryDays
                          : ''
                      }
                      onChange={(e) =>
                        setRule({
                          ...rule,
                          recoveryDays: e.target.valueAsNumber,
                        })
                      }
                    />
                    <span className="block font-normal">
                      Choose 1 to 365 days for new removals. Earlier dates stay
                      the same. After this time the draft stays in Older drafts.
                      Sellers can still get it back.
                    </span>
                  </label>
                )}
                {name==='websitePerformance'&&rule.speed&&rule.mode==='on'&&<SpeedSettings value={rule.speed} change={speed=>setRule({...rule,speed})}/>}
                {name === 'sellerAccountMenu' && rule.sellerMenu && (rule.mode === 'on' || rule.mode === 'selected') &&
                  <fieldset className="min-w-0 rounded-xl border p-3">
                    <legend className="px-1 font-semibold">Seller menu shortcuts</legend>
                    <p className="mb-2 text-sm">Choose what appears under the shop photo. Account security and sign out always stay. Hiding a shortcut keeps the page available in Seller Studio.</p>
                    {sellerMenuKeys.map(key => (
                      <label key={key} className="flex min-h-11 items-center gap-3 py-2 text-sm">
                        <input type="checkbox" className="size-5 shrink-0" checked={rule.sellerMenu?.includes(key)}
                          onChange={event => setRule({ ...rule, sellerMenu: sellerMenuKeys.filter(item =>
                            item === key ? event.target.checked : rule.sellerMenu?.includes(item)) })} />
                        {sellerMenuChoices[key]}
                      </label>
                    ))}
                    <p className="mt-2 text-sm">Bank reminders follow the timing you set in Bank reminders. Staff also need Staff link in the shop turned on. A selected shop needs a saved registration.</p>
                  </fieldset>}
                {name==='bankReminders' && (rule.mode==='on' || rule.mode==='selected') &&
                  <label className="block space-y-2 font-semibold">Start bank reminders
                    <select className={field} value={rule.bankReminderTime}
                      onChange={event=>setRule({...rule,bankReminderTime:event.target.value as BankReminderTime})}>
                      {Object.entries(bankReminderTimes).map(([value,label])=><option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>}
                {name === 'gifts' && rule.gift && (
                  <GiftFields
                    value={rule.gift}
                    change={(gift) => setRule({ ...rule, gift })}
                  />
                )}
                {name === 'packing' && (
                  <>
                    <label className="block font-semibold">
                      Packing steps
                      <span className="block font-normal">
                        Write one step per line. Sellers check them in this
                        order.
                      </span>
                      <textarea
                        className={field}
                        rows={6}
                        value={rule.checks.join('\n')}
                        onChange={(e) =>
                          setRule(
                            keepStepExamples({
                              ...rule,
                              checks: e.target.value.split('\n'),
                            }),
                          )
                        }
                      />
                    </label>
                    <PackingFields
                      rule={rule}
                      setRule={(next) => setRule(keepStepExamples(next))}
                      categories={categories}
                    />
                    <PackingExamplesEditor rule={rule} setRule={setRule} />
                  </>
                )}
                <label className="block font-semibold">
                  Start time in Nepal (optional)
                  <input
                    type="datetime-local"
                    className={field}
                    value={when}
                    onChange={(e) => setWhen(e.target.value)}
                  />
                  <span className="font-normal">Leave empty to apply now.</span>
                </label>
              </>
            )}
            {!urgent && presets.length > 0 && (
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer font-semibold">
                  Reuse a saved choice
                </summary>
                <p>
                  Use a recent choice as a starting point. Check the shops and
                  dates, then give a new reason. Nothing changes until you
                  confirm.
                </p>
                {presets.map((item, index) => (
                  <div key={index} className="border-t pt-2">
                    <p>
                      {taskTime(item.at)} · {item.reason}
                    </p>
                    <p>{describe(item.after)}</p>
                    <button
                      type="button"
                      className={action}
                      onClick={() => {
                        applyRule(item.after);
                        setWhen('');
                        setReason('');
                        dialog.current?.scrollTo(0, 0);
                      }}
                    >
                      Use this choice
                    </button>
                  </div>
                ))}
              </details>
            )}
            <label className="block font-semibold">
              Reason for change
              <input
                className={field}
                value={reason}
                maxLength={300}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            {!urgent && (
              <button
                type="button"
                className="min-h-11 font-semibold underline"
                onClick={() => {
                  applyRule(initialRule(name));
                  setWhen('');
                }}
              >
                Use original defaults
              </button>
            )}
          </>
        )}
        {error && (
          <p className="rounded-lg bg-[#fce8df] p-3" role="alert">
            {error}
          </p>
        )}
        {blocked &&
          (name !== 'reviewRewards' || setup?.rewardLedger !== false) && (
            <p className="font-semibold">
              Complete the setup above before turning this on. You can still
              pause it.
            </p>
          )}
        {blocked &&
          name === 'reviewRewards' &&
          setup?.rewardLedger === false && (
            <p className="font-semibold">
              You can preview this offer. Add the review points ledger before
              saving it.
            </p>
          )}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
          <button
            className={action}
            disabled={busy}
            onClick={() => {
              if (preview) {
                setPreview(undefined);
                setError('');
              } else close();
            }}
          >
            {preview ? 'Back' : 'Cancel'}
          </button>
          <button
            className={primary}
            disabled={busy || blocked}
            onClick={preview ? confirm : review}
          >
            {busy
              ? 'Saving…'
              : preview
                ? forReview
                  ? 'Send for approval'
                  : 'Confirm change'
                : 'Preview change'}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function Approval({
  categories,
  setup,
  request,
  actor,
  panel,
  now,
  saved,
}: {
  setup?: OperationsSetup;
  categories: Categories;
  request: Panel['requests'][number];
  actor: string;
  panel: Panel;
  now: number;
  saved: (panel: Panel, message: string) => void;
}) {
  const { change } = request;
  const { key, rule } = change;
  const setting = panel.settings[key],
    feature = features[key];
  const warning = ['on', 'selected'].includes(rule.mode)
    ? setupNote(key, setup, change.starts ?? now, rule)
    : null;
  const mine = request.actor === actor;
  const [choice, choose] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const deadline = Math.min(
    request.expires,
    change.starts ?? request.expires,
    change.currentStart ?? request.expires,
  );
  const label =
    choice === 'withdraw'
      ? 'Withdraw request'
      : choice === 'decline'
        ? 'Decline request'
        : 'Approve change';
  return (
    <article className="max-w-2xl space-y-3 rounded-2xl border bg-white p-4 text-sm [overflow-wrap:anywhere]">
      <h3 className="text-base font-bold">{feature.name}</h3>
      <p>
        From {request.displayName} · {taskTime(request.submitted)}
      </p>
      <p>{change.reason}</p>
      <div className="rounded-lg bg-[#f6f3eb] p-3 space-y-2">
        <p>
          <strong>Now</strong> · {describe(setting.rule)}
        </p>
        <RuleDetails
          categories={categories}
          shops={panel.shops}
          rule={setting.rule}
        />
        {setting.planned && (
          <>
            <p>This replaces {timing(setting)}.</p>
            <RuleDetails
              categories={categories}
              shops={panel.shops}
              rule={setting.planned.rule}
            />
          </>
        )}
        <p>
          <strong>Requested</strong> · {describe(rule)} ·{' '}
          {change.starts ? taskTime(change.starts) : 'Once approved'}
        </p>
        <RuleDetails categories={categories} shops={panel.shops} rule={rule} />
        <p>{summary(key, rule)}</p>
        {deadline > now && (
          <p>{impact(panel, key, rule, change.starts ?? now, setup)}</p>
        )}
        <SetupFacts feature={key} setup={setup} now={now} />
        {warning && (
          <p className="rounded-lg bg-[#fff5df] p-3">
            {warning} Check setup before approving. You can still{' '}
            {mine ? 'withdraw' : 'decline'} this request.
          </p>
        )}
      </div>
      {deadline <= now ? (
        <p>This request has expired. Open the feature to make a new request.</p>
      ) : (
        <form
          data-form-id="staff.control-review"
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || !choice || (warning && choice === 'approve')) return;
            const form = event.currentTarget;
            const input = new FormData(form);
            setBusy(true);
            setError('');
            try {
              const response = await fetch('/api/admin/control-centre', {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  [ACTOR_INTENT_HEADER]: actor,
                },
                body: JSON.stringify({
                  key,
                  id: request.id,
                  decision: choice,
                  reason: input.get('reason'),
                  password: input.get('password'),
                }),
              });
              const data = (await response.json()) as Panel & {
                error?: string;
              };
              if (!response.ok) {
                setError(data.error || 'Refresh and check the request.');
                return;
              }
              saved(
                data,
                feature.name +
                  (choice === 'approve'
                    ? change.starts
                      ? ' approved and scheduled.'
                      : ' approved and saved.'
                    : choice === 'withdraw'
                      ? ' withdrawn. The setting stays the same.'
                      : ' declined. The setting stays the same.'),
              );
            } catch {
              setError('Refresh and check the history before trying again.');
            } finally {
              const field = form.elements.namedItem(
                'password',
              ) as HTMLInputElement;
              if (field) field.value = '';
              setBusy(false);
            }
          }}
        >
          <p>Decide before {taskTime(deadline)} Nepal time.</p>
          <label className="block font-semibold">
            Decision
            <select
              className={field}
              value={choice}
              required
              disabled={busy}
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Choose a decision</option>
              <option disabled={!!warning} value="approve">
                Approve as shown
              </option>
              {mine ? (
                <option value="withdraw">
                  Withdraw and keep the current setting
                </option>
              ) : (
                <option value="decline">
                  Decline and keep the current setting
                </option>
              )}
            </select>
          </label>
          {choice && (
            <>
              <label className="block font-semibold">
                Reason for this decision
                <input
                  className={field}
                  name="reason"
                  maxLength={300}
                  required
                />
              </label>
              {mine && (
                <p>Enter your password again to confirm your decision.</p>
              )}
              <label className="block font-semibold">
                Your password
                <input
                  className={field}
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
              {error && <p role="alert">{error}</p>}
              <button className={primary} disabled={busy}>
                {busy ? 'Saving…' : label}
              </button>
            </>
          )}
        </form>
      )}
    </article>
  );
}

function stepNames(rule: Rule) {
  return new Set(
    [
      ...rule.checks.slice(0, 12).map((text) => text.trim()),
      ...(rule.extraSteps ?? []).map((step) => step.text.trim()),
    ].filter(Boolean),
  );
}

function keepStepExamples(rule: Rule) {
  if (!rule.packingExamples) return rule;
  const names = stepNames(rule);
  return {
    ...rule,
    packingExamples: rule.packingExamples.filter((item) =>
      names.has(item.step),
    ),
  };
}

function PackingExamplesEditor({
  rule,
  setRule,
}: {
  rule: Rule;
  setRule: (next: Rule) => void;
}) {
  const choices = rule.packingExamples ?? [];
  const names = [...stepNames(rule)];
  return (
    <details
      className="space-y-3 rounded-xl border p-3"
      open={choices.length > 0}
    >
      <summary className="min-h-11 cursor-pointer font-semibold">
        Illustrations for sellers (optional) · {choices.length}
      </summary>
      <p>
        Sellers see these drawings as they pack. Photo rules stay the same. If
        you change the words of a step, choose its drawing again.
      </p>
      {!names.length && <p>Write a step above to add a drawing.</p>}
      {names.map((step) => {
        const selected = choices.find(
          (item) => item.step === step,
        )?.illustration;
        return (
          <div key={step} className="space-y-2">
            <label className="block wrap-anywhere font-semibold">
              {step}
              <select
                className={field}
                value={selected ?? ''}
                onChange={(event) => {
                  const illustration = event.target.value;
                  const packingExamples = choices.filter(
                    (item) => item.step !== step,
                  );
                  if (isIllustration(illustration))
                    packingExamples.push({ step, illustration });
                  setRule({ ...rule, packingExamples });
                }}
              >
                <option value="">No illustration</option>
                {Object.entries(packingIllustrations).map(([id, drawing]) => (
                  <option key={id} value={id}>
                    {drawing.title}
                  </option>
                ))}
              </select>
            </label>
            {selected && <PackingIllustration illustration={selected} />}
          </div>
        );
      })}
    </details>
  );
}

function PackingFields({
  rule,
  setRule,
  categories,
}: {
  rule: Rule;
  setRule: (v: Rule) => void;
  categories: Categories;
}) {
  const steps = rule.extraSteps ?? [];
  const update = (newSteps: NonNullable<Rule['extraSteps']>) =>
    setRule({ ...rule, extraSteps: newSteps });
  return (
    <details
      className="rounded-xl border p-3 space-y-3"
      open={steps.length > 0}
    >
      <summary className="font-semibold cursor-pointer min-h-11">
        Extra steps by category · {steps.length}
      </summary>
      <p>
        For example, choose Pottery and add “Wrap each cup on its own”. Sellers
        see this when they select an item in that category.
      </p>
      {steps.map((step, index) => {
        const change = (values: Partial<typeof step>) =>
          update(steps.map((s, i) => (i === index ? { ...s, ...values } : s)));
        return (
          <fieldset
            key={index}
            className="rounded-xl bg-[#f6f3eb] p-3 space-y-2"
          >
            <legend className="font-semibold">Extra step {index + 1}</legend>
            <label className="block">
              Applies to
              <select
                className={field}
                value={step.categoryId ?? ''}
                onChange={(e) => change({ categoryId: e.target.value || null })}
              >
                <option value="">All items</option>
                {step.categoryId &&
                  !categories.some((c) => c.id === step.categoryId) && (
                    <option value={step.categoryId} disabled>
                      Category no longer available
                    </option>
                  )}
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nameEn}
                    {c.nameNe ? ' · ' + c.nameNe : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              What to check
              <input
                className={field}
                value={step.text}
                maxLength={140}
                onChange={(e) => change({ text: e.target.value })}
              />
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                className="size-5"
                checked={step.optional}
                onChange={(e) => change({ optional: e.target.checked })}
              />
              Optional for the seller
            </label>
            <button
              type="button"
              className={action}
              onClick={() => update(steps.filter((_, i) => i !== index))}
            >
              Remove step {index + 1}
            </button>
          </fieldset>
        );
      })}
      {steps.length < 8 ? (
        <button
          type="button"
          className={action}
          onClick={() =>
            update([...steps, { text: '', categoryId: null, optional: false }])
          }
        >
          Add an extra step
        </button>
      ) : (
        <p>All eight extra steps are in use. Remove one to add another.</p>
      )}
    </details>
  );
}
