import type { Rule } from '@/lib/control-centre/features';
import {
  defaultTagChoices,
  reviewPrompts,
  wordKeys,
  type Translation,
} from '@/lib/reviews/options';

const field =
  'mt-1 block min-h-11 min-w-0 w-full rounded-lg border bg-white px-2 py-1 text-base text-[#14213d]';
function Words({
  label,
  value,
  change,
  limit,
}: {
  label: string;
  value: Translation;
  change: (value: Translation) => void;
  limit: number;
}) {
  return (
    <fieldset className="grid min-w-0 gap-2 sm:grid-cols-2">
      <legend className="font-semibold">{label}</legend>
      {(['en', 'ne'] as const).map((lang) => (
        <label key={lang} className="min-w-0">
          {lang === 'en' ? 'English' : 'नेपाली'}
          <input
            value={value[lang]}
            lang={lang}
            required
            maxLength={limit}
            className={field}
            onChange={(event) =>
              change({ ...value, [lang]: event.target.value })
            }
          />
        </label>
      ))}
    </fieldset>
  );
}

export function ReviewSettingsFields({
  name,
  rule,
  change,
}: {
  name: string;
  rule: Rule;
  change: (rule: Rule) => void;
}) {
  const { reviewWords, tagChoices, snoozeDays } = rule;
  if (name === 'reviewReminders')
    return (
      <div className="min-w-0 space-y-2 text-sm">
        <label className="block font-semibold">
          Days before the next reminder
          <input
            type="number"
            min={1}
            max={90}
            required
            className={field}
            value={Number.isInteger(snoozeDays) ? snoozeDays : ''}
            onChange={(event) =>
              change({ ...rule, snoozeDays: event.target.valueAsNumber })
            }
          />
        </label>
        <p>
          Choose 1 to 90 days. Buyers who already asked to wait keep their date.
        </p>
      </div>
    );
  if (name === 'reviews' && reviewWords)
    return (
      <div className="min-w-0 space-y-4 text-sm">
        <p>
          Use short, fair prompts. Only the stars are required. Buyers can
          choose English or Nepali.
        </p>
        {wordKeys.map((k) => (
          <Words
            key={k}
            label={reviewPrompts[k].en}
            limit={k === 'hint' ? 160 : 60}
            value={reviewWords[k]}
            change={(words) =>
              change({ ...rule, reviewWords: { ...reviewWords, [k]: words } })
            }
          />
        ))}
      </div>
    );
  if (name !== 'reviewTags' || !tagChoices) return null;
  return (
    <div className="min-w-0 space-y-4 text-sm">
      <p>
        Give both views equal space. Show or hide each pair together. Earlier
        reviews keep the words the buyer chose.
      </p>
      {tagChoices.map((item, i) => {
        const update = (patch: Partial<typeof item>) =>
          change({
            ...rule,
            tagChoices: tagChoices.map((row) =>
              row === item ? { ...row, ...patch } : row,
            ),
          });
        const original = defaultTagChoices[item.pair];
        return (
          <section
            key={item.pair}
            className="min-w-0 space-y-2 rounded-lg border p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex min-h-11 items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={item.enabled}
                  onChange={(e) => update({ enabled: e.target.checked })}
                />
                Show pair {i + 1}
              </label>
              {i > 0 && (
                <button
                  type="button"
                  className="min-h-11 underline"
                  onClick={() => {
                    const next = [...tagChoices];
                    [next[i - 1], next[i]] = [item, next[i - 1]];
                    change({ ...rule, tagChoices: next });
                  }}
                >
                  Move pair {i + 1} up
                </button>
              )}
            </div>
            {(['first', 'second'] as const).map((side) => (
              <Words
                key={side}
                label={original[side].en}
                limit={48}
                value={item[side]}
                change={(words) => update({ [side]: words })}
              />
            ))}
          </section>
        );
      })}
    </div>
  );
}

function Both({ words }: { words: Translation }) {
  return (
    <>
      {words.en} · <span lang="ne">{words.ne}</span>
    </>
  );
}
export function ReviewSettingsSummary({ rule }: { rule: Rule }) {
  const { reviewWords, tagChoices, snoozeDays } = rule;
  if (snoozeDays)
    return (
      <p>
        Wait {snoozeDays} {snoozeDays === 1 ? 'day' : 'days'} before another
        reminder.
      </p>
    );
  if (reviewWords)
    return (
      <ul className="min-w-0 space-y-2 wrap-anywhere">
        {wordKeys.map((k) => (
          <li key={k}>
            <Both words={reviewWords[k]} />
          </li>
        ))}
      </ul>
    );
  if (tagChoices)
    return (
      <ul className="min-w-0 space-y-2 wrap-anywhere">
        {tagChoices.map((row) => (
          <li key={row.pair}>
            {row.enabled ? 'Shown' : 'Hidden'} · <Both words={row.first} />
            <br />
            <Both words={row.second} />
          </li>
        ))}
      </ul>
    );
  return null;
}
