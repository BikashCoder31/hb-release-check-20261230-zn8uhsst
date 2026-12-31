import { useId, useLayoutEffect, useRef } from 'react';
import {
  filterLabel,
  filterTitle,
  labelLimit,
  quickFilterOrder,
  relatedMaximum,
  type FilterDisplay,
  type FilterLabelKey,
} from '@/lib/catalog/display-options';
import type { Rule } from '@/lib/control-centre/features';

const field =
  'mt-1 min-h-11 w-full min-w-0 rounded-lg border bg-white px-3 text-base font-normal';
const action =
  'min-h-11 rounded-lg border bg-white px-3 font-semibold disabled:opacity-50';
function groupName(key: FilterLabelKey, display: FilterDisplay) {
  return (
    filterLabel(display.labels, key, true) +
    (display.labels[key].en ? '' : ' (usual name)')
  );
}

export function CatalogDisplayPreview({ rule }: { rule: Rule }) {
  if (rule.relatedLimit !== undefined)
    return (
      <p>
        Up to {rule.relatedLimit} other{' '}
        {rule.relatedLimit === 1 ? 'product' : 'products'} per page
      </p>
    );
  const display = rule.filterDisplay;
  if (!display) return null;
  return (
    <div className="space-y-1 wrap-anywhere">
      <p>
        {display.order
          ? 'Order for both lists'
          : 'Usual order for each list. Quick filters shown below.'}
      </p>
      <p>
        {groupName('q', display)} · {groupName('sort', display)}
      </p>
      <ol className="list-decimal pl-5">
        {(display.order ?? quickFilterOrder).map((key) => (
          <li key={key}>
            {groupName(key, display)}
            {key === 'price' && (
              <span>
                {' '}
                · {groupName('maxPrice', display)} ·{' '}
                {groupName('minimum_price_npr', display)} if shown
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function CatalogDisplayFields({
  rule,
  change,
}: {
  rule: Rule;
  change: (rule: Rule) => void;
}) {
  const orderId = useId();
  const moveButton = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    // Reordering can detach the focused button or disable it at either end.
    const button = moveButton.current;
    moveButton.current = null;
    if (!button) return;
    const target = button.disabled
      ? button.parentElement?.querySelector<HTMLButtonElement>('button:enabled')
      : button;
    target?.focus();
    target?.scrollIntoView({ block: 'nearest' });
  }, [rule.filterDisplay?.order]);
  if (rule.relatedLimit !== undefined)
    return (
      <div className="space-y-2">
        <label className="block font-semibold">
          Other products per page
          <select
            className={field}
            value={rule.relatedLimit}
            onChange={(event) =>
              change({ ...rule, relatedLimit: Number(event.target.value) })
            }
          >
            {Array.from({ length: relatedMaximum }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
        <p>
          Shoppers may see fewer if the shop has fewer public items with photos.
          This does not change any orders.
        </p>
        <p lang="ne">
          तस्बिर भएका सार्वजनिक सामान थोरै भएमा कम सामान देखिन्छन्। यसले अर्डर बदल्दैन।
        </p>
      </div>
    );
  const display = rule.filterDisplay;
  if (!display) return null;
  const order = display.order ?? quickFilterOrder;
  const move = (index: number, step: number, button: HTMLButtonElement) => {
    moveButton.current = button;
    const next = [...order];
    const target = index + step;
    [next[index], next[target]] = [next[target], next[index]];
    change({
      ...rule,
      filterDisplay: { labels: display.labels, order: next },
    });
  };
  const edit = (key: FilterLabelKey) => (
    <fieldset className="min-w-0 space-y-2 pt-2">
      <legend className="font-bold">{filterTitle(key)}</legend>
      {(['en', 'ne'] as const).map((lang) => (
        <label key={lang} className="block font-semibold">
          {lang === 'en' ? 'English name' : 'Nepali name (optional)'}
          <input
            className={field}
            lang={lang}
            maxLength={labelLimit}
            value={display.labels[key][lang]}
            onChange={(event) =>
              change({
                ...rule,
                filterDisplay: {
                  ...display,
                  labels: {
                    ...display.labels,
                    [key]: {
                      ...display.labels[key],
                      [lang]: event.target.value,
                    },
                  },
                },
              })
            }
          />
        </label>
      ))}
    </fieldset>
  );
  return (
    <section className="min-w-0 space-y-3 wrap-anywhere">
      <h3 className="font-bold">Shop filter names and order</h3>
      <p>
        Open a name to edit it. Quick filters show English. More filters also
        shows Nepali when you add it.
      </p>
      <p>
        Move a group to set the order in both lists. Shoppers only see available
        filters. Brand, size and order settings still apply.
      </p>
      <p lang="ne">नाम फेर्न समूह खोल्नुहोस्। समूह सार्दा दुवै सूचीको क्रम बदलिन्छ।</p>
      <p>
        For search, sort, category, occasion and minimum price, leave the
        English name blank to keep the usual words.
      </p>
      <details className="rounded-lg border p-3">
        <summary className="min-h-11 cursor-pointer content-center font-semibold">
          Search and sort names
        </summary>
        {edit('q')}
        {edit('sort')}
      </details>
      <ol className="space-y-2">
        {order.map((key, index) => {
          const title = groupName(key, display);
          const first = index === 0;
          const last = index === order.length - 1;
          const hint = orderId + '-' + key;
          return (
            <li key={key} className="space-y-2 rounded-lg border p-3">
              <details>
                <summary className="min-h-11 cursor-pointer content-center font-semibold">
                  {index + 1}. {title}
                </summary>
                {edit(key)}
                {key === 'price' && edit('maxPrice')}
                {key === 'price' && (
                  <>
                    <p className="my-2">
                      The minimum price name only appears if the shop form
                      already asks for it.
                    </p>
                    {edit('minimum_price_npr')}
                  </>
                )}
              </details>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={action}
                  aria-label={'Move ' + title + ' up'}
                  disabled={first}
                  aria-describedby={first ? hint : undefined}
                  onClick={(event) => move(index, -1, event.currentTarget)}
                >
                  Move up
                </button>
                <button
                  type="button"
                  className={action}
                  aria-label={'Move ' + title + ' down'}
                  disabled={last}
                  aria-describedby={last ? hint : undefined}
                  onClick={(event) => move(index, 1, event.currentTarget)}
                >
                  Move down
                </button>
              </div>
              {(first || last) && (
                <p id={hint} className="text-sm text-slate-700">
                  {first && last
                    ? 'This is the only filter group.'
                    : first
                      ? 'This group is already first. You can move it down.'
                      : 'This group is already last. You can move it up.'}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {display.order && (
        <button
          className={action}
          type="button"
          onClick={() =>
            change({ ...rule, filterDisplay: { ...display, order: null } })
          }
        >
          Use the usual order for each list
        </button>
      )}
    </section>
  );
}
