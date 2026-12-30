'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useBrowserReady } from '@/hooks/use-browser-ready';
import { bestChoices, type Priority } from '@/lib/catalog/compare-choices';
import type { ComparisonProduct } from '@/lib/catalog/public-comparison';
import { formatPaisaExact } from '@/lib/marketplace/money-display';

export function HelpChoose({ products }: { products: ComparisonProduct[] }) {
  const interactive = useBrowserReady();
  const [priority, setPriority] = useState<Priority>('price');
  const [budget, setBudget] = useState('');
  const matches = bestChoices(products, priority, budget.trim());
  return (
    <details className="rounded-2xl border border-[#e2d6c2] bg-white px-4 text-sm leading-6">
      <summary className="cursor-pointer min-h-12 py-3 font-semibold text-[#8b1b26]">
        Help me choose
      </summary>
      {!interactive && <output className="block">Loading your choices…</output>}
      <div className="grid gap-4 pb-4 sm:grid-cols-2">
        <div className="space-y-3">
          <fieldset disabled={!interactive}>
            <legend className="font-semibold">What matters most?</legend>
            {(['price', 'time'] as const).map((p) => (
              <label key={p} className="flex min-h-11 items-center gap-2">
                <input
                  className="size-5 accent-[#a8232e]"
                  type="radio"
                  name="priority"
                  value={p}
                  checked={priority === p}
                  onChange={() => setPriority(p)}
                />
                {p === 'price' ? 'Lowest price' : 'Ready to send soonest'}
              </label>
            ))}
          </fieldset>
          <label className="block font-semibold">
            Item budget in rupees (optional)
            <input
              disabled={!interactive}
              inputMode="numeric"
              maxLength={8}
              placeholder="For example, 1500"
              value={budget}
              className="block min-h-11 w-full rounded-lg border px-3 text-base font-normal"
              onChange={(e) => setBudget(e.target.value)}
              aria-invalid={!matches}
            />
          </label>
          <p>
            We compare the lowest available price for each item before delivery
            and fees. Your budget stays on this page.
          </p>
        </div>
        <div className="min-w-0 rounded-xl bg-[#f7f4ec] p-4" aria-live="polite">
          {!matches ? (
            <p>Use a whole number of rupees, such as 1500.</p>
          ) : !matches.length ? (
            <p>
              {budget
                ? 'No available choice fits this budget. Try a larger amount or clear the budget.'
                : 'None of these items is available to order right now.'}
            </p>
          ) : (
            <>
              <h2 className="font-bold text-base">
                {matches.length > 1
                  ? 'These choices tie'
                  : priority === 'price'
                    ? 'Lowest available price'
                    : 'Ready to send soonest'}
              </h2>
              {matches.map((choice) => (
                <div
                  className="py-2 border-b border-[#ded4bd] wrap-anywhere"
                  key={choice.href}
                >
                  <Link
                    className="inline-flex min-h-11 items-center font-semibold underline text-[#8b1b26]"
                    href={choice.href}
                    prefetch={false}
                  >
                    {choice.name}
                    {choice.variant ? ' · ' + choice.variant : ''}
                  </Link>
                  <p>
                    {formatPaisaExact(choice.price)} · {choice.availability}
                  </p>
                </div>
              ))}
              <p className="mt-2">
                Open an item to check the size and delivery date. Time to send
                does not include the trip to your address.
              </p>
            </>
          )}
        </div>
      </div>
    </details>
  );
}
