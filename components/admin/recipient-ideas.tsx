'use client';

import {
  recipientLimit,
  recipientLimits,
  type RecipientIdea,
} from '@/lib/catalog/recipient-ideas';

const fieldLabels = {
  name: 'English name',
  nepali: 'Nepali name',
  tip: 'English tip',
  tipNe: 'Nepali tip',
  search: 'Suggested search (optional)',
};
const action = 'min-h-11 rounded-lg border bg-white px-3 text-sm font-semibold';
const field =
  'mt-1 block w-full min-w-0 rounded-lg border bg-white px-2 py-2 text-base font-normal';

export function RecipientIdeaFields({
  value,
  onChange,
}: {
  value: RecipientIdea[];
  onChange: (value: RecipientIdea[]) => void;
}) {
  function move(index: number, offset: number) {
    const next = [...value];
    next.splice(index + offset, 0, ...next.splice(index, 1));
    onChange(next);
  }
  return (
    <section className="min-w-0 space-y-3">
      <p>
        List up to eight people or groups in the order shoppers should see them.
        Use short tips in both languages.
      </p>
      <p>
        Suggest an item like “mug”. Only shoppers who pick it will search for
        that item. Who the gift is for stays private.
      </p>
      {value.map((row, index) => (
        <details key={row.id} className="min-w-0 rounded-lg border p-2">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold wrap-anywhere">
            {index + 1}. {row.name || 'New choice'} ·{' '}
            <span lang="ne">{row.nepali}</span>
          </summary>
          <div className="space-y-3">
            {(Object.keys(fieldLabels) as (keyof typeof fieldLabels)[]).map(
              (key) => {
                const props = {
                  value: row[key],
                  maxLength: recipientLimits[key],
                  lang: key === 'nepali' || key === 'tipNe' ? 'ne' : 'en',
                  className: field,
                  onChange: (
                    event: React.ChangeEvent<
                      HTMLInputElement | HTMLTextAreaElement
                    >,
                  ) =>
                    onChange(
                      value.map((item) =>
                        item === row
                          ? { ...row, [key]: event.target.value }
                          : item,
                      ),
                    ),
                };
                return (
                  <label key={key} className="block font-semibold">
                    {fieldLabels[key]}
                    {key === 'tip' || key === 'tipNe' ? (
                      <textarea {...props} rows={3} />
                    ) : (
                      <input {...props} />
                    )}
                  </label>
                );
              },
            )}
            <div className="flex flex-wrap gap-2">
              {index > 0 && (
                <button
                  type="button"
                  className={action}
                  onClick={() => move(index, -1)}
                >
                  Move up
                </button>
              )}
              {index < value.length - 1 && (
                <button
                  type="button"
                  className={action}
                  onClick={() => move(index, 1)}
                >
                  Move down
                </button>
              )}
              {value.length > 1 && (
                <button
                  type="button"
                  className={action}
                  onClick={() => onChange(value.filter((item) => item !== row))}
                >
                  Remove choice
                </button>
              )}
            </div>
          </div>
        </details>
      ))}
      {value.length < recipientLimit && (
        <button
          type="button"
          className={action}
          onClick={() =>
            onChange([
              ...value,
              {
                id: 'r-' + crypto.randomUUID(),
                name: '',
                nepali: '',
                tip: '',
                tipNe: '',
                search: '',
              },
            ])
          }
        >
          Add choice
        </button>
      )}
    </section>
  );
}

export function RecipientIdeaPreview({ value }: { value: RecipientIdea[] }) {
  return (
    <ol className="list-decimal space-y-2 pl-5 wrap-anywhere">
      {value.map((row) => (
        <li key={row.id}>
          <strong>
            {row.name} · <span lang="ne">{row.nepali}</span>
          </strong>
          <p>{row.tip}</p>
          <p lang="ne">{row.tipNe}</p>
          {row.search && <p>Try “{row.search}”</p>}
        </li>
      ))}
    </ol>
  );
}
