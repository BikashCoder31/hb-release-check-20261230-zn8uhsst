'use client';

import { useState } from 'react';
import { useBrowserReady } from '@/hooks/use-browser-ready';
import {
  giftAmounts,
  giftDefaults,
  type GiftOptions,
} from '@/lib/control-centre/features';
import {
  recipientDefaults,
  type RecipientIdea,
} from '@/lib/catalog/recipient-ideas';
import { Gift } from 'lucide-react';

type Choice = { slug: string; nameEn: string; nameNe?: string | null };
const field =
  'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[#d9c8ae] bg-white px-3 py-2 font-normal';
const choice =
  'min-h-11 max-w-full rounded-xl border px-3 font-semibold wrap-anywhere aria-pressed:bg-[#14213d] aria-pressed:text-white';

export function GiftFinder({
  guide = giftDefaults,
  ordersOpen = true,
  categories,
  occasions,
  groups = [],
  inSeason = [],
  ideas = recipientDefaults,
  today,
}: {
  guide?: GiftOptions;
  ordersOpen?: boolean;
  categories: readonly Choice[];
  occasions: readonly Choice[];
  groups?: readonly { name: string; entries: readonly Choice[] }[];
  inSeason?: readonly Choice[];
  ideas?: readonly RecipientIdea[];
  today: string;
}) {
  const interactive = useBrowserReady();
  const [ne, setNe] = useState(false);
  const [recipient, setRecipient] = useState('');
  const [chosenSearch, setChosenSearch] = useState('');
  const [occasion, setOccasion] = useState('');
  const [budget, setBudget] = useState('');
  const [date, setDate] = useState('');
  const [ready, setReady] = useState(false);
  const idea = ideas.find((row) => row.id === recipient);
  const trySearch = Boolean(idea?.search && chosenSearch === idea.search);
  const days = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
  const name = (item: Choice) =>
    !item.nameNe
      ? item.nameEn
      : ne
        ? item.nameNe + ' · ' + item.nameEn
        : item.nameEn + ' · ' + item.nameNe;
  const options = (list: readonly Choice[]) =>
    list.map((item) => (
      <option key={item.slug} value={item.slug}>
        {name(item)}
      </option>
    ));

  return (
    <details className="rounded-2xl border border-[#d9c8ae] bg-[#fffdf9] px-4 text-sm">
      <summary className="min-h-12 cursor-pointer py-3 font-semibold wrap-anywhere">
        <Gift className="mr-2 inline-block size-5 text-primary" aria-hidden />
        <span>{guide.title}</span>{' '}
        <span lang="ne" className="ml-1 font-normal text-[#46536f]">
          {guide.nepali}
        </span>
      </summary>
      <form
        action="/shop"
        method="get"
        data-form-id="catalog.filters"
        lang={ne ? 'ne' : 'en'}
        className="space-y-4 border-t py-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p>
            {ne
              ? 'जुनसुकै प्रश्न छोड्न सक्नुहुन्छ। यसले सबै पसलमा फेरि खोज्छ।'
              : 'Skip any question. This starts a fresh search across all shops.'}
          </p>
          <button
            type="button"
            lang={ne ? 'en' : 'ne'}
            className={choice}
            disabled={!interactive}
            onClick={() => setNe(!ne)}
          >
            {ne ? 'English' : 'नेपाली'}
          </button>
        </div>
        {!interactive && (
          <output className="block">
            Loading shortcuts. You can still enter a budget below.
          </output>
        )}
        {inSeason.length > 0 && (
          <fieldset
            className="flex min-w-0 flex-wrap items-center gap-2"
            aria-label={ne ? 'अहिलेका अवसर' : 'In season now'}
          >
            <span>
              In season now · <span lang="ne">अहिलेका अवसर</span>
            </span>
            {inSeason.map((item) => (
              <button
                type="button"
                disabled={!interactive}
                key={item.slug}
                aria-pressed={occasion === item.slug}
                onClick={() =>
                  setOccasion(occasion === item.slug ? '' : item.slug)
                }
                className={choice}
              >
                {name(item)}
              </button>
            ))}
          </fieldset>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {!!ideas.length && (
            <div className="min-w-0">
              <label className="block font-semibold">
                {ne ? 'कसका लागि हो?' : 'Who is it for?'}
                <select
                  className={field}
                  value={recipient}
                  onChange={(event) => {
                    setRecipient(event.target.value);
                    setChosenSearch('');
                  }}
                >
                  <option value="">{ne ? 'जो कोही' : 'Anyone'}</option>
                  {ideas.map((row) => (
                    <option key={row.id} value={row.id}>
                      {ne ? row.nepali : row.name}
                    </option>
                  ))}
                </select>
              </label>
              <div
                aria-live="polite"
                className="mt-1 text-[#46536f] wrap-anywhere"
              >
                {idea && <p>{ne ? idea.tipNe : idea.tip}</p>}
                {idea?.search && (
                  <button
                    type="button"
                    aria-pressed={trySearch}
                    className={choice + ' mt-2'}
                    onClick={() =>
                      setChosenSearch(trySearch ? '' : idea.search)
                    }
                  >
                    {ne
                      ? '“' + idea.search + '” खोज्नुहोस्'
                      : 'Search for “' + idea.search + '”'}
                  </button>
                )}
              </div>
              {trySearch && idea?.search && (
                <input type="hidden" name="q" value={idea.search} />
              )}
            </div>
          )}
          {!!categories.length && (
            <label className="min-w-0 font-semibold">
              {ne ? 'उहाँलाई के मन पर्छ?' : 'What do they like?'}
              <select name="category" className={field}>
                <option value="">{ne ? 'सबै प्रकार' : 'Any category'}</option>
                {options(categories)}
              </select>
            </label>
          )}
          {!!occasions.length && (
            <label className="min-w-0 font-semibold">
              {ne ? 'कुन अवसरका लागि हो?' : 'What’s the occasion?'}
              <select
                name="occasion"
                className={field}
                value={occasion}
                onChange={(event) => setOccasion(event.target.value)}
              >
                <option value="">{ne ? 'सबै अवसर' : 'Any occasion'}</option>
                {groups.length
                  ? groups.map((group) => (
                      <optgroup
                        key={group.name}
                        label={
                          ne && group.name === 'More occasions'
                            ? 'अरू अवसर'
                            : group.name
                        }
                      >
                        {options(group.entries)}
                      </optgroup>
                    ))
                  : options(occasions)}
              </select>
            </label>
          )}
          <div className="min-w-0">
            <label className="block font-semibold">
              {ne
                ? 'एउटा सामानमा बढीमा कति खर्च गर्ने? (रु)'
                : 'Most you want to spend per item (NPR)'}
              <input
                className={field}
                type="number"
                name="maxPrice"
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
                inputMode="decimal"
                min="0"
                step="0.01"
                max="1000000000"
                placeholder={ne ? 'जस्तै १५००' : 'For example, 1500'}
              />
              <span className="mt-1 block font-normal text-[#46536f]">
                {ne
                  ? 'ढुवानी र अरू शुल्क छुट्टै लाग्छ।'
                  : 'Delivery and fees are extra.'}
              </span>
            </label>
            {guide.budgets && (
              <div className="mt-2 flex flex-wrap gap-1">
                {giftAmounts(guide.budgets).map((amount) => (
                  <button
                    key={amount}
                    disabled={!interactive}
                    type="button"
                    aria-pressed={budget === String(amount)}
                    className={choice}
                    onClick={() =>
                      setBudget(budget === String(amount) ? '' : String(amount))
                    }
                  >
                    {ne
                      ? 'रु ' + amount.toLocaleString('ne-NP') + ' सम्म'
                      : 'Up to Rs ' + amount.toLocaleString('en-NP')}
                  </button>
                ))}
              </div>
            )}
          </div>
          {ordersOpen && (
            <label className="min-w-0 font-semibold">
              {ne ? 'कहिलेसम्म चाहिन्छ?' : 'When do you need it?'}
              <input
                className={field}
                type="date"
                min={today}
                value={date}
                onChange={(event) => {
                  const next = event.target.value;
                  setDate(next);
                  setReady(
                    !!next &&
                      guide.readyDays > 0 &&
                      Date.parse(next) - Date.parse(today) <=
                        guide.readyDays * 86400000,
                  );
                }}
              />
            </label>
          )}
          {ordersOpen && (
            <label className="flex min-h-11 items-center gap-2 font-semibold">
              <input
                className="size-5"
                name="ready"
                value="1"
                type="checkbox"
                checked={ready}
                onChange={(event) => setReady(event.target.checked)}
              />
              {ne ? 'पठाउन तयार सामान मात्र' : 'Ready to dispatch only'}
            </label>
          )}
        </div>
        {ordersOpen && date && (
          <output className="block rounded-xl bg-[#f5efe3] p-3">
            {days < 0 ? (
              ne ? (
                'आज वा त्यसपछिको दिन रोज्नुहोस्।'
              ) : (
                'Choose today or a later day.'
              )
            ) : (
              <>
                {ne
                  ? days === 0
                    ? 'आजै चाहिन्छ। '
                    : 'तपाईंसँग ' + days.toLocaleString('ne-NP') + ' दिन छ। '
                  : days === 0
                    ? 'You need this today. '
                    : days === 1
                      ? 'You have one day. '
                      : 'You have ' + days + ' days. '}
                {guide.readyDays > 0 &&
                  days <= guide.readyDays &&
                  ready &&
                  (ne
                    ? 'पठाउन तयार सामान छानिएको छ। यो हटाउन सक्नुहुन्छ। '
                    : 'We selected items ready to dispatch. You can untick this. ')}
                {ne
                  ? 'अर्डर गर्दा आफ्नो ठेगानामा पुग्ने समय जाँच्नुहोस्। यो दिनसम्म पुग्ने पक्का छैन।'
                  : 'Check delivery to your address at checkout. Arrival by this date is not guaranteed.'}
              </>
            )}
          </output>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            className="min-h-11 rounded-xl bg-[#14213d] px-5 font-semibold text-white"
          >
            {ne ? 'उपहार हेर्नुहोस्' : 'Show gifts'}
          </button>
          {(ordersOpen || ideas.length > 0) && (
            <p className="text-[#46536f]">
              {!ideas.length
                ? ne
                  ? 'मिति यहीँ रहन्छ।'
                  : 'Your date stays on this page.'
                : ordersOpen
                  ? ne
                    ? 'कसका लागि हो र मिति यहीँ रहन्छन्।'
                    : 'Your recipient and date stay on this page.'
                  : ne
                    ? 'कसका लागि हो भन्ने कुरा यहीँ रहन्छ।'
                    : 'Your recipient stays on this page.'}
            </p>
          )}
        </div>
      </form>
    </details>
  );
}
