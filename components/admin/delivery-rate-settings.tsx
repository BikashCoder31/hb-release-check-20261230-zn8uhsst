'use client';

import { askBeforeChange } from '@/components/ui/ask-before-change';
import { FormGuide } from '@/components/forms/form-guide';
import { useEffect, useState, type SyntheticEvent } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  DEFAULT_ADDITIONAL_SHOP_PERCENT, deliveryChargeForStores, validAdditionalShopPercent, type DeliveryRates,
} from '@/lib/checkout/delivery-rates';
import { formatPaisaExact } from '@/lib/marketplace/money-display';
import { DISTRICTS_BY_PROVINCE } from '@/lib/checkout/nepal-address';
import { ConfiguredFields } from '@/components/forms/configured-fields';
import { usePublishedFormConfig } from '@/components/forms/form-config-client';
import { configuredJsonPayload, readConfiguredSubmission } from '@/lib/forms/client-submission';
import { clearSessionAttempt, getOrCreateSessionAttempt, hasSessionAttempt, sessionAttemptKey } from '@/lib/forms/client-attempt';

const districts = Object.values(DISTRICTS_BY_PROVINCE).flat().sort();
const baseKeys = ['expectedVersion', 'rates', 'additionalShopPercent', 'reason', 'requestId', 'formVersion', 'customAnswers'];

export function DeliveryRateSettings({ rates }: { rates: DeliveryRates }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(false);
  const attemptKey = sessionAttemptKey('staff.delivery-rate', 'default');
  useEffect(() => { const timer = window.setTimeout(() => setRetry(hasSessionAttempt(attemptKey)), 0); return () => window.clearTimeout(timer); }, [attemptKey]);
  const catalog = usePublishedFormConfig('staff.delivery-rate');
  const [overrides, setOverrides] = useState(Object.keys(rates.districts));
  const [district, setDistrict] = useState('');
  const [message, setMessage] = useState('');
  const currentPercent = rates.additionalShopPercent ?? DEFAULT_ADDITIONAL_SHOP_PERCENT;
  const [extraPercent, setExtraPercent] = useState(String(currentPercent));
  const percent = extraPercent.trim() ? Number(extraPercent) : NaN;

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!catalog.config || !catalog.canSubmit) return;
    const form = event.currentTarget;
    let configured: ReturnType<typeof configuredJsonPayload>;
    try {
      const values = readConfiguredSubmission(form, catalog.config, baseKeys);
      configured = configuredJsonPayload(catalog.config, values.answers, baseKeys);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'Review the configured fields.');
      return;
    }
    const fields = new FormData(form);
    const amount = (name: string) => Math.round(Number(fields.get(name)) * 100);
    const zones = { valley: amount('valley'), terai: amount('terai'), nationwide: amount('nationwide') };
    const districtRates = Object.fromEntries(overrides.map((name) => [name, amount(`district-${name}`)]));
    setMessage(''); setError('');
    if (!validAdditionalShopPercent(percent)) {
      setError('Enter a whole number from 0 to 100 for each extra shop.');
      return;
    }
    const changes: string[] = [];
    if (percent !== currentPercent) changes.push(`Each extra shop changes from ${currentPercent}% to ${percent}% of the first price.`);
    const price = (value: number | undefined) => value === undefined ? 'zone price' : formatPaisaExact(value);
    function checkPrice(name: string, previous: number | undefined, next: number | undefined) {
      if (previous !== next) changes.push(`${name} changes from ${price(previous)} to ${price(next)}.`);
    }
    checkPrice('Kathmandu Valley', rates.zones.valley, zones.valley);
    checkPrice('Terai', rates.zones.terai, zones.terai);
    checkPrice('Other districts', rates.zones.nationwide, zones.nationwide);
    for (const name of new Set([...overrides, ...Object.keys(rates.districts)])) {
      checkPrice(name, rates.districts[name], districtRates[name]);
    }
    if (changes.length && !await askBeforeChange([
      ...changes,
      'This starts now for new manual orders at all shops. Buyers with an old price must check it again. Existing orders and Nepal Can Move prices stay the same.',
    ].join('\n'), 'Save delivery charges')) return;
    setPending(true); setRetry(true);
    try {
      const requestId = getOrCreateSessionAttempt(attemptKey);
      const response = await fetch('/api/admin/delivery-rates', { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: rates.version, rates: { zones, districts: districtRates, additionalShopPercent: percent }, reason: fields.get('reason'), ...configured, requestId }) });
      const result = await response.json().catch(() => null) as { saved?: boolean; error?: string; code?: string } | null;
      if (result?.code === 'stale_version') catalog.handleSubmissionResponse(response, result.code);
      if (!response.ok) throw new Error(result?.error ?? 'Delivery rates could not be saved. Retry the same request.');
      if (result?.saved !== true) throw new Error('The response could not confirm this change. Retry the same request.');
      clearSessionAttempt(attemptKey); setRetry(false); setMessage('Manual delivery rates saved for future orders.'); router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Delivery rates could not be saved.'); }
    finally { setPending(false); }
  }

  const field = (name: string, label: string, initial: number) => (
    <label key={name} className="block" htmlFor={`rate-${name}`}>{label} (NPR) <span aria-hidden="true">*</span>
      <input id={`rate-${name}`} name={name} type="number" min="0" max="1000000" step="0.01"
        defaultValue={initial / 100} required className="mt-1 block min-h-11 w-full rounded-lg border bg-background p-2" />
    </label>
  );

  return <form data-form-id="staff.delivery-rate" onSubmit={(event) => void submit(event)} className="space-y-5 rounded-2xl border bg-card p-4 sm:p-5">
      <FormGuide formId="staff.delivery-rate" />

    <p className="text-xs text-muted-foreground">* Required field</p>
    <fieldset disabled={pending} className="space-y-5">
      <legend className="font-semibold">Manual delivery price for one shop</legend>
      <div className="grid gap-4 sm:grid-cols-3">
        {field('valley', 'Kathmandu Valley', rates.zones.valley)}
        {field('terai', 'Terai priority districts', rates.zones.terai)}
        {field('nationwide', 'Other Nepal districts', rates.zones.nationwide)}
      </div>
      <p className="text-sm">Delivery usually takes 1–3 days in Kathmandu, Bhaktapur and Lalitpur, 2–5 days in priority Terai districts and 3–7 days elsewhere.</p>
      <div className="space-y-2">
        <label htmlFor="rate-extra-shop" className="block font-semibold">Each extra shop (%) <span aria-hidden="true">*</span></label>
        <p id="extra-shop-help" className="text-sm">Use part of the first shop’s price. Enter 0 for no extra charge or 100 for the full price. The default is {DEFAULT_ADDITIONAL_SHOP_PERCENT}%.</p>
        <input id="rate-extra-shop" name="additionalShopPercent" type="number" required min="0" max="100" step="1"
          value={extraPercent} onChange={(event) => setExtraPercent(event.target.value)}
          aria-describedby="extra-shop-help extra-shop-example" className="block min-h-11 w-full max-w-40 rounded-lg border bg-background p-2" />
        <p id="extra-shop-example" aria-live="polite" className="text-sm">
          {validAdditionalShopPercent(percent)
            ? `If one shop costs Rs 100, two shops cost ${formatPaisaExact(deliveryChargeForStores(10000, 2, percent))} and three cost ${formatPaisaExact(deliveryChargeForStores(10000, 3, percent))}.`
            : 'Enter a whole number from 0 to 100.'}
        </p>
      </div>
      <h2 className="font-semibold">Set a price for a district</h2>
      <p className="text-sm text-muted-foreground">A district price replaces the zone price until you choose “Use zone rate” and save.</p>
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor="rate-district">District
          <select id="rate-district" className="block rounded border bg-background p-2 max-md:min-h-11" value={district} onChange={(event) => setDistrict(event.target.value)}>
            <option value="">Select district</option>
            {districts.filter((name) => !overrides.includes(name)).map((name) => <option key={name}>{name}</option>)}
          </select>
        </label>
        <button type="button" className="rounded border p-2 max-md:min-h-11" disabled={!district} onClick={() => { setOverrides([...overrides, district]); setDistrict(''); }}>Add district rate</button>
      </div>
      {overrides.map((name) => <div key={name} className="flex flex-wrap items-end gap-3">
        {field(`district-${name}`, name, rates.districts[name] ?? 0)}
        <button type="button" className="rounded border p-2 max-md:min-h-11" onClick={() => setOverrides(overrides.filter((value) => value !== name))}>Use zone rate for {name}</button>
      </div>)}
      <label htmlFor="rate-reason" className="block">Reason for change <span aria-hidden="true">*</span>
        <textarea id="rate-reason" name="reason" minLength={10} maxLength={500} placeholder="Explain the change in at least 10 characters" required className="mt-1 block w-full rounded border bg-background p-2" />
      </label>
      <Link href="/admin/staff-form-history?kind=delivery-rate" className="block text-sm underline">View delivery rate form history</Link>
      {catalog.config ? <ConfiguredFields config={catalog.config} baseKeys={baseKeys} /> : null}
      {!catalog.canSubmit ? <p role="alert" className="text-sm text-destructive">{catalog.message || 'Loading form configuration…'}</p> : null}
      <button disabled={!catalog.canSubmit || pending} className="rounded bg-primary p-3 text-primary-foreground">Save rates for future orders</button>
    </fieldset>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {retry ? <div className="space-y-2 text-xs text-muted-foreground"><p>A rate change may already have succeeded. Check current rates before retrying. Changed values keep the same request reference and may conflict.</p><button type="button" className="rounded border p-2 max-md:min-h-11" disabled={pending} onClick={async () => {
      if (!(await askBeforeChange('A prior rate change may already have succeeded. Check the rates first. Starting a new attempt may duplicate it. Continue?'))) return;
      clearSessionAttempt(attemptKey); setRetry(false); setError('');
      if (catalog.status === 'stale') catalog.refresh();
    }}>Start a new attempt</button></div> : null}
    <output aria-live="polite">{message}</output>
  </form>;
}
