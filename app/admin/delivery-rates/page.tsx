import Link from 'next/link';
import { env } from 'cloudflare:workers';
import { AdminPageTitle } from '@/components/admin/page-help';
import { DeliveryRateSettings } from '@/components/admin/delivery-rate-settings';
import { taskTime } from '@/lib/admin/task-time';
import { requireStaffPage } from '@/lib/auth/staff';
import { readNcmWeights } from '@/lib/delivery/ncm-weight-control';
import { readDeliveryFunding } from '@/lib/checkout/delivery-funding';
import { readControl } from '@/lib/control-centre/access';
import { ncmRateCheckout } from '@/lib/delivery/ncm-checkout';
import { DEFAULT_ADDITIONAL_SHOP_PERCENT, deliveryChargeForStores, validateDeliveryRates } from '@/lib/checkout/delivery-rates';
import { requireDatabase } from '@/lib/db/d1';
import { getDeliveryRates } from '@/lib/db/repositories/delivery-rates';
import { formatPaisaExact } from '@/lib/marketplace/money-display';

export const dynamic = 'force-dynamic';

function RateHistoryDetails({ config }: { config: string }) {
  let saved;
  try { saved = validateDeliveryRates(JSON.parse(config)); }
  catch { return <p>Ask site support to check this saved price.</p>; }
  return <details className="text-sm">
    <summary className="cursor-pointer py-2 text-primary">Each extra shop added {saved.additionalShopPercent ?? DEFAULT_ADDITIONAL_SHOP_PERCENT}% · See prices</summary>
    <ul>
      <li>Kathmandu Valley {formatPaisaExact(saved.zones.valley)}</li>
      <li>Terai {formatPaisaExact(saved.zones.terai)}</li>
      <li>Other districts {formatPaisaExact(saved.zones.nationwide)}</li>
      {Object.entries(saved.districts).map(([name, price]) => <li key={name}>{name} {formatPaisaExact(price)}</li>)}
    </ul>
  </details>;
}

async function ParcelPricing({ db }: { db: D1Database }) {
  const pricing = await readNcmWeights(db, env).catch(() => null);
  if (!pricing) return <p role="alert">We can’t price delivery. Check weight charges in the Control Centre.</p>;
  if (pricing.paused) return <p role="alert">NCM quotes and bookings are paused. Check the weight charges in the Control Centre.</p>;
  const { tariff } = pricing;
  if (!tariff) return <p>Checkout uses the route price alone. Set up weight charges in the Control Centre.</p>;
  return <>
    <p>Each shop sends one parcel. The route price covers the first {tariff.includedGrams / 1000} kg.
      Each extra kg adds {tariff.extraBpsPerKg / 100}% of that price. A half kg adds half as much.</p>
    <p>Checkout adds up the packed weights for each shop. The limit is {tariff.maxGrams / 1000} kg per parcel.
      If a weight is missing, ask the seller to fill in <strong>Packed weight</strong> under Details &amp; delivery.</p>
    <p>Check the packed parcel before booking. Keep the amount the buyer agreed to pay.</p>
  </>;
}

export default async function DeliveryRatesPage() {
  const staff = await requireStaffPage('/admin/delivery-rates');
  if (staff.role !== 'super_admin') return <p>Only the Super Admin can manage delivery rates.</p>;
  const db = requireDatabase(env as unknown as { DB?: D1Database });
  const rates = await getDeliveryRates(db);
  const history = await db.prepare(
    `SELECT v.id,v.reason,v.created_at AS createdAt,v.config_json AS config,u.display_name AS actor
     FROM delivery_rate_versions v LEFT JOIN users u ON u.id=v.created_by ORDER BY v.created_at DESC,v.id DESC LIMIT 20`,
  ).all<{id: string; reason: string; createdAt: number; config: string; actor: string | null}>();
  const valley = rates.zones.valley;
  const percent = rates.additionalShopPercent ?? DEFAULT_ADDITIONAL_SHOP_PERCENT;
  const [funding, subsidy] = await Promise.all([readDeliveryFunding(db).catch(() => null), readControl(db, 'deliverySubsidy')]);
  const budget = (subsidy.setting.rule.deliveryBudgetRs ?? 0) * 100;

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <AdminPageTitle><h1 className="section-title">Delivery charges</h1></AdminPageTitle>
      <Link className="section-link inline-flex min-h-11 items-center" href="/admin/orders/delivery-partners">Couriers and booking settings</Link>
    </div>
    <p>New manual prices start as soon as you save, for all shops. Buyers with an old price must check it again. Existing orders and seller payments stay the same.</p>
    <section className="space-y-2 rounded-2xl border bg-card p-5">
      {ncmRateCheckout(env) ? <>
        <h2 className="font-heading text-xl">Nepal Can Move sets the delivery fees</h2>
        <p>Checkout checks the price from each shop to the buyer. If a price is missing, checkout waits.</p>
        <ParcelPricing db={db} />
        <p>The rates below apply only to manual delivery. Changing them will not change Nepal Can Move prices.</p>
      </> : <>
      <h2 className="font-heading text-xl">How much will the buyer pay?</h2>
      <p>At the Kathmandu Valley zone price, one shop costs <strong>{formatPaisaExact(valley)}</strong> and
        two cost <strong>{formatPaisaExact(deliveryChargeForStores(valley, 2, percent))}</strong>.
        More items from the same shop add no extra charge.</p>
      <details className="text-sm text-muted-foreground">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-primary">How we calculate delivery</summary>
        <p>A district price replaces the zone price. The first shop costs the full price.
          Each extra shop adds {percent}% of that price. We round the total to the nearest paisa.</p>
      </details>
      </>}
    </section>
    <section className="space-y-2 rounded-2xl border bg-card p-5">
      <h2 className="font-heading text-xl">Delivery discounts</h2>
      <p>Hastabazaar pays part of the delivery fee for each eligible order. Courier prices stay the same.</p>
      {funding ? <>
        <p>Used {formatPaisaExact(funding.spentPaisa)} across {funding.orders} orders, including cancelled orders.</p>
        {['on', 'selected'].includes(subsidy.setting.rule.mode)
          ? <p>{formatPaisaExact(Math.max(0, budget - funding.spentPaisa))} left from {formatPaisaExact(budget)}. Each new offer needs room for the full limit of {formatPaisaExact(subsidy.setting.rule.deliveryCapRs! * 100)}.</p>
          : <p>New delivery discounts are off.</p>}
      </> : <p role="alert">Ask site support to check the delivery discount records.</p>}
      <Link className="inline-flex min-h-11 items-center underline" href="/admin/control-centre?update=11">Manage discounts and NCM weight charges</Link>
    </section>
    <DeliveryRateSettings key={rates.version} rates={rates} />
    <section className="rounded-2xl border bg-card" aria-label="Rate history">
      <h2 className="border-b px-5 py-4 font-heading text-xl">Rate history</h2>
      <p className="px-5 py-3 text-sm">The last 20 prices are shown in Nepal time. To go back, enter the earlier prices above and save again.</p>
      <ul className="divide-y">
        {history.results.map(v => <li key={v.id} className="grid gap-1 px-5 py-4 sm:grid-cols-[14rem_minmax(0,1fr)]">
          <span className="text-sm text-muted-foreground">{v.createdAt ? taskTime(v.createdAt) : 'Initial rate'}</span>
          <div className="min-w-0 wrap-anywhere">
            <p>{v.actor ? <strong>{v.actor} · </strong> : null}{v.reason}</p>
            <RateHistoryDetails config={v.config} />
          </div>
        </li>)}
      </ul>
      {!history.results.length && <p className="px-5 py-4 text-muted-foreground">No saved changes yet.</p>}
    </section>
  </div>;
}

export const metadata = { title: 'Delivery rates · Admin' };
