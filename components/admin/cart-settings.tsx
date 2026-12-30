import Link from 'next/link';
import type { Rule } from '@/lib/control-centre/features';
import { cartDefaults, type CartSettings } from '@/lib/cart/control-options';

export function CartSettingsFields({
  name,
  rule,
  change,
}: {
  name: string;
  rule: Rule;
  change: (rule: Rule) => void;
}) {
  if (!Object.hasOwn(cartDefaults, name)) return null;
  const values: CartSettings = {
    ...cartDefaults[name as keyof typeof cartDefaults],
    ...rule,
  };
  function field(
    key: keyof CartSettings,
    label: string,
    min: number,
    max: number,
    factor = 1,
  ) {
    const amount = values[key];
    return (
      <label className="grid min-w-0 gap-1 text-sm font-semibold">
        {label}
        <input
          type="number"
          inputMode={factor === 1 ? 'numeric' : 'decimal'}
          min={min}
          max={max}
          step={1 / factor}
          className="min-h-11 w-full min-w-0 rounded-lg border bg-background px-3 font-normal"
          value={
            typeof amount === 'number' && Number.isFinite(amount)
              ? amount / factor
              : ''
          }
          onChange={(event) => {
            const n = event.currentTarget.valueAsNumber;
            change({
              ...rule,
              [key]: Number.isFinite(n)
                ? Number((n * factor).toFixed(6))
                : undefined,
            });
          }}
        />
      </label>
    );
  }
  return (
    <fieldset className="grid min-w-0 gap-3">
      {name === 'cartLimits' ? (
        <>
          <legend className="mb-2 font-semibold">
            Limits for a new cart or order
          </legend>
          {field('cartLines', 'Different items or choices', 1, 20)}
          {field('itemQuantity', 'How many of each', 1, 10)}
          <p>
            Saved items stay in the cart. Buyers can choose fewer items. Off or
            paused uses 20 items and 10 of each.
          </p>
        </>
      ) : name === 'ncmWeights' ? (
        <>
          <legend className="mb-2 font-semibold">
            Nepal Can Move door delivery
          </legend>
          {field(
            'includedGrams',
            'Weight in the route price (grams)',
            50,
            30000,
          )}
          {field('maxGrams', 'Most each parcel can weigh (grams)', 50, 30000)}
          {field(
            'extraBpsPerKg',
            'Extra for each kg (% of route price)',
            0.01,
            1000,
            100,
          )}
          <p>
            At 50%, an extra half kg adds Rs 25 to a Rs 100 route. Check the
            courier agreement first. Off uses the site’s original rate. Paused
            stops new quotes and bookings.
          </p>
          <Link className="underline" href="/admin/delivery-rates">
            Check delivery charges
          </Link>
        </>
      ) : (
        <>
          <legend className="mb-2 font-semibold">
            Hastabazaar pays part of delivery
          </legend>
          {field(
            'deliveryMinimumRs',
            'Minimum item total before codes (Rs)',
            0,
            1000000,
          )}
          {field('deliveryCapRs', 'Most we pay per order (Rs)', 1, 1000000)}
          {field(
            'deliveryBudgetRs',
            'All money set aside, including earlier orders (Rs)',
            0,
            100000000,
          )}
          <p>
            Only use money already set aside. All shops in the order must
            qualify. The offer stops when the remaining money cannot cover it.
            Cancelled orders still count.
          </p>
          <Link className="underline" href="/admin/delivery-rates">
            Check money used for delivery
          </Link>
        </>
      )}
    </fieldset>
  );
}

export function CartSettingsSummary({ rule }: { rule: Rule }) {
  if (rule.cartLines !== undefined)
    return (
      <span>
        Up to {rule.cartLines} different items and {rule.itemQuantity} of each
        when on. Off or paused uses 20 and 10.
      </span>
    );
  if (rule.includedGrams !== undefined)
    return (
      <span>
        When on, {rule.includedGrams} g included,{' '}
        {Number(rule.extraBpsPerKg) / 100}% more per extra kg, {rule.maxGrams} g
        limit. Off uses the site’s original rate. Paused stops new quotes and
        bookings.
      </span>
    );
  if (rule.deliveryBudgetRs !== undefined)
    return (
      <span>
        When on, up to Rs {rule.deliveryCapRs} off delivery on items worth Rs{' '}
        {rule.deliveryMinimumRs} or more. Total set aside including earlier
        orders is Rs {rule.deliveryBudgetRs}.
      </span>
    );
  return null;
}
