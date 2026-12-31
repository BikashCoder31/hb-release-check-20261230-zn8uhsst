import { useId, useRef, useState } from 'react';
import type { Rule } from '../../lib/control-centre/features';
import {
  dayNames,
  invoicePrintDefaults,
  type InvoicePrint,
  printDefaults,
  calendarDefaults,
  type PrintDefaults,
  type PreparationCalendar,
} from '../../lib/control-centre/packing';

const field =
  'block min-h-11 w-full min-w-0 rounded-lg border border-slate-400 bg-white px-3 font-normal';
const item = 'flex min-h-11 gap-2 items-center';
export function FulfilmentEditor({
  name,
  rule,
  change,
  categories,
}: {
  name: string;
  rule: Rule;
  change: (partial: Partial<Rule>) => void;
  categories: readonly { id: string; nameEn: string }[];
}) {
  const [holiday, setHoliday] = useState('');
  const holidayHintId = useId();
  const holidayDate = useRef<HTMLInputElement>(null);
  function number(
    label: string,
    value: number,
    min: number,
    max: number,
    save: (value: number) => void,
  ) {
    return (
      <label className="block min-w-0 font-semibold">
        {label}
        <input
          className={field}
          type="number"
          min={min}
          max={max}
          required
          value={Number.isNaN(value) ? '' : value}
          onChange={(e) => save(e.target.valueAsNumber)}
        />
      </label>
    );
  }
  if (name === 'bulkPreparation')
    return number(
      'Most orders to start at once',
      rule.preparationLimit ?? 5,
      2,
      10,
      (preparationLimit) => change({ preparationLimit }),
    );
  if (name === 'packingPhotos') {
    const ids = rule.fragileCategories ?? [];
    return (
      <fieldset className="space-y-2 text-sm">
        <legend className="font-semibold">
          Private packing photos · प्याकिङको फोटो
        </legend>
        <p>
          Require a photo before pickup for each line at this amount or more.
          Count all units of that item. For fragile categories, always ask for a
          photo.
        </p>
        {number(
          'Ask for a photo from (Rs)',
          rule.photoRupees ?? 5000,
          1,
          10000000,
          (photoRupees) => change({ photoRupees }),
        )}
        <details>
          <summary className="cursor-pointer py-3 font-semibold">
            Fragile categories · {ids.length}
          </summary>
          <div className="max-h-60 overflow-auto">
            {[
              ...categories,
              ...ids
                .filter((id) => !categories.some((c) => c.id === id))
                .map((id) => ({ id, nameEn: 'Unavailable category' })),
            ].map(({ id, nameEn }) => (
              <label key={id} className={item}>
                <input
                  type="checkbox"
                  checked={ids.includes(id)}
                  onChange={(e) =>
                    change({
                      fragileCategories: e.target.checked
                        ? [...ids, id]
                        : ids.filter((x) => x !== id),
                    })
                  }
                />
                {nameEn}
              </label>
            ))}
          </div>
        </details>
      </fieldset>
    );
  }
  if (name === 'invoicePrinting') {
    const p = rule.invoicePrint ?? invoicePrintDefaults;
    return (
      <fieldset className="space-y-2 text-sm">
        <legend className="font-semibold">Shop invoice · पसलको बिल</legend>
        <p>
          Each copy shows the same invoice number, issuer and amounts. Small
          sheets can take more pages. Off keeps one A4 copy.
        </p>
        <p lang="ne">
          सबै प्रतिमा बिल नम्बर, जारी गर्ने पक्ष र रकम उही रहन्छ। बन्द गर्दा
          एक प्रति A4 मा छापिन्छ।
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="font-semibold">
            Invoice paper
            <select
              className={field}
              value={p.size}
              onChange={(e) =>
                change({
                  invoicePrint: {
                    ...p,
                    size: e.target.value as InvoicePrint['size'],
                  },
                })
              }
            >
              <option>A4</option>
              <option>A5</option>
              <option value="thermal">Thermal · 100 × 150 mm</option>
            </select>
          </label>
          {number('Invoice copies', p.copies, 1, 3, (copies) =>
            change({ invoicePrint: { ...p, copies } }),
          )}
        </div>
      </fieldset>
    );
  }
  if (name === 'packingSlips') {
    const p = rule.printing ?? printDefaults;
    const set = (v: Partial<PrintDefaults>) =>
      change({ printing: { ...p, ...v } });
    return (
      <fieldset className="space-y-2 text-sm">
        <legend className="font-semibold">Print defaults · छपाइ</legend>
        <p>
          Use these settings for shop slips and labels. Sellers can choose paper
          for their printer. Order details and the invoice stay as saved.
        </p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label>
            Paper
            <select
              className={field}
              value={p.size}
              onChange={(e) =>
                set({ size: e.target.value as PrintDefaults['size'] })
              }
            >
              <option>A4</option>
              <option>A5</option>
              <option value="thermal">Thermal · 100 × 150 mm</option>
            </select>
          </label>
          <label>
            Print headings
            <select
              className={field}
              value={p.language}
              onChange={(e) =>
                set({ language: e.target.value as PrintDefaults['language'] })
              }
            >
              <option value="en">English</option>
              <option value="ne">नेपाली</option>
            </select>
          </label>
          {number('Copies', p.copies, 1, 3, (copies) => set({ copies }))}
        </div>
        <label className={item}>
          <input
            type="checkbox"
            checked={p.giftCard}
            onChange={(e) => set({ giftCard: e.target.checked })}
          />
          Offer a blank gift card with single slips
        </label>
        <label className={item}>
          <input
            type="checkbox"
            checked={p.handover}
            onChange={(e) => set({ handover: e.target.checked })}
          />
          Offer a pickup record to fill in by hand
        </label>
      </fieldset>
    );
  }
  if (name !== 'preparationCalendar') return null;
  const c = rule.calendar ?? calendarDefaults;
  const holidayHint =
    c.holidays.length >= 50
      ? 'You have 50 holidays. Remove a date before adding another.'
      : !holiday
        ? 'Choose a date first.'
        : c.holidays.includes(holiday)
          ? 'This date is already a holiday. Choose another date.'
          : '';
  const set = (v: Partial<PreparationCalendar>) =>
    change({ calendar: { ...c, ...v } });
  return (
    <fieldset className="min-w-0 space-y-3 text-sm">
      <legend className="font-semibold">
        Working hours in Nepal · काम गर्ने समय
      </legend>
      <p>
        Count from release. Holds pause the clock. Earlier notices also apply to
        open orders. The usual 6 and 12 hour limits and the 24 hour check still
        apply, even on days off.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {number(
          'Cash · Remind after hours',
          c.codReminder,
          1,
          6,
          (codReminder) => set({ codReminder }),
        )}
        {number(
          'Cash · Alert staff after hours',
          c.codEscalation,
          c.codReminder + 1,
          12,
          (codEscalation) => set({ codEscalation }),
        )}
        {number(
          'Paid · Remind after hours',
          c.paidReminder,
          1,
          6,
          (paidReminder) => set({ paidReminder }),
        )}
        {number(
          'Paid · Alert staff after hours',
          c.paidEscalation,
          c.paidReminder + 1,
          12,
          (paidEscalation) => set({ paidEscalation }),
        )}
        {number('Opening hour (0 to 23)', c.opens, 0, 23, (opens) =>
          set({ opens }),
        )}
        {number('Closing hour (1 to 24)', c.closes, c.opens + 1, 24, (closes) =>
          set({ closes }),
        )}
      </div>
      <div className="flex flex-wrap gap-x-4">
        {dayNames.map((name, i) => (
          <label key={name} className={item}>
            <input
              type="checkbox"
              checked={c.days.includes(i)}
              onChange={(e) =>
                set({
                  days: e.target.checked
                    ? [...c.days, i]
                    : c.days.filter((d) => d !== i),
                })
              }
            />
            {name}
          </label>
        ))}
      </div>
      <label className="block">
        Holiday date
        <input
          ref={holidayDate}
          className={field + ' mt-2 max-[240px]:px-0'}
          type="date"
          value={holiday}
          aria-describedby={holidayHint ? holidayHintId : undefined}
          onChange={(e) => setHoliday(e.target.value)}
        />
      </label>
      <button
        type="button"
        className="min-h-11 underline disabled:opacity-50"
        disabled={Boolean(holidayHint)}
        aria-describedby={holidayHint ? holidayHintId : undefined}
        onClick={(event) => {
          set({ holidays: [...c.holidays, holiday] });
          setHoliday('');
          // Return keyboard focus without reopening a touch user's date picker.
          if (event.detail === 0) holidayDate.current?.focus();
        }}
      >
        Add holiday
      </button>
      <output id={holidayHintId} className="block text-sm text-slate-700 empty:hidden">
        {holidayHint}
      </output>
      {c.holidays.map((d) => (
        <button
          className="block min-h-11 underline"
          key={d}
          type="button"
          onClick={(event) => {
            set({ holidays: c.holidays.filter((x) => x !== d) });
            if (event.detail === 0) holidayDate.current?.focus();
          }}
        >
          Remove {d}
        </button>
      ))}
    </fieldset>
  );
}
