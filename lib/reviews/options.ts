import { parseReviewTags, reviewTagPairs, type ReviewTag } from './tags';

export type Translation = { en: string; ne: string };
export const reviewPrompts = {
  heading: { en: 'How were your items?', ne: 'तपाईंलाई सामान कस्तो लाग्यो?' },
  rating: { en: 'Your rating', ne: 'तपाईंको मूल्याङ्कन' },
  tags: { en: 'What did you notice?', ne: 'तपाईंले के याद गर्नुभयो?' },
  title: { en: 'Title', ne: 'शीर्षक' },
  body: { en: 'Your review', ne: 'तपाईंको समीक्षा' },
  hint: {
    en: 'What did you like? How was the size, finish and packing?',
    ne: 'के मन पर्‍यो? आकार, बनावट र प्याकिङ कस्तो थियो?',
  },
  photos: { en: 'Customer photos', ne: 'तपाईंका तस्बिरहरू' },
  send: { en: 'Submit review', ne: 'समीक्षा पठाउनुहोस्' },
};
export type ReviewWords = typeof reviewPrompts;
export type TagChoice = {
  pair: number;
  enabled: boolean;
  first: Translation;
  second: Translation;
};
export type TagWords = Partial<Record<ReviewTag, Translation>>;
export type ReviewSettings = {
  reviewWords?: ReviewWords;
  tagChoices?: TagChoice[];
  snoozeDays?: number;
};
export const defaultSnoozeDays = 7;
const nepali = [
  ['तस्बिरमा जस्तै छ', 'तस्बिरभन्दा फरक छ'],
  ['राम्रो बनेको छ', 'थप ध्यान चाहिन्छ'],
  ['देखाइएकै आकार छ', 'आकार फरक थियो'],
];
export const defaultTagChoices: TagChoice[] = reviewTagPairs.map(
  ([a, b], pair) => ({
    pair,
    enabled: true,
    first: { en: a.label, ne: nepali[pair][0] },
    second: { en: b.label, ne: nepali[pair][1] },
  }),
);

export function reviewField(key: string, field: string) {
  return (
    (key === 'reviews' && field === 'reviewWords') ||
    (key === 'reviewTags' && field === 'tagChoices') ||
    (key === 'reviewReminders' && field === 'snoozeDays')
  );
}

function exact(record: unknown, keys: string[]) {
  if (
    !record ||
    typeof record !== 'object' ||
    Array.isArray(record) ||
    Object.keys(record).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(record, k))
  )
    throw new RangeError(
      'Check the review choices and fill in both languages.',
    );
}
export const wordKeys = Object.keys(reviewPrompts) as (keyof ReviewWords)[];

function translation(words: Translation, length: number) {
  exact(words, ['en', 'ne']);
  for (const text of [words.en, words.ne]) {
    if (
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > length ||
      /[\p{Cc}<>\u202a-\u202e\u2066-\u2069]/u.test(text)
    )
      throw new RangeError(
        'Use 1 to ' + length + ' characters in both languages. Use plain text.',
      );
  }
  return { en: words.en.trim(), ne: words.ne.trim() };
}

// Older rules lack the optional fields. Keep their original behaviour.
export function reviewSettings(
  key: string,
  value: ReviewSettings = {},
): ReviewSettings {
  if (key === 'reviewReminders') {
    const { snoozeDays = defaultSnoozeDays } = value;
    if (!Number.isInteger(snoozeDays) || snoozeDays < 1 || snoozeDays > 90)
      throw new RangeError('Choose a whole number of days from 1 to 90.');
    return { snoozeDays };
  }
  if (key === 'reviews') {
    const { reviewWords = reviewPrompts } = value;
    exact(reviewWords, wordKeys);
    const words = { ...reviewPrompts };
    for (const k of wordKeys)
      words[k] = translation(reviewWords[k], k === 'hint' ? 160 : 60);
    return { reviewWords: words };
  }
  if (key === 'reviewTags') {
    const { tagChoices = defaultTagChoices } = value;
    const seen = new Set<number>();
    const en = new Set<string>(),
      ne = new Set<string>();
    if (
      !Array.isArray(tagChoices) ||
      tagChoices.length !== reviewTagPairs.length
    )
      throw new RangeError('Keep each pair of phrases together.');
    const choices = tagChoices.map((choice) => {
      exact(choice, ['pair', 'enabled', 'first', 'second']);
      const { pair, enabled } = choice;
      if (
        typeof enabled !== 'boolean' ||
        !Number.isInteger(pair) ||
        !reviewTagPairs[pair] ||
        seen.has(pair)
      )
        throw new RangeError('Use each pair of phrases once.');
      seen.add(pair);
      const first = translation(choice.first, 48),
        second = translation(choice.second, 48);
      for (const words of [first, second]) {
        const key = words.en.normalize().toLowerCase();
        if (en.has(key) || ne.has(words.ne.normalize()))
          throw new RangeError('Use different words for each phrase.');
        en.add(key);
        ne.add(words.ne.normalize());
      }
      return { pair, enabled, first, second };
    });
    if (!choices.some((choice) => choice.enabled))
      throw new RangeError('Keep one pair or turn off quick tags.');
    return { tagChoices: choices };
  }
  return {};
}

export function visibleTagPairs(choices: TagChoice[] = defaultTagChoices) {
  return choices
    .filter((choice) => choice.enabled)
    .map(({ pair, first, second }) => [
      { code: reviewTagPairs[pair][0].code, words: first },
      { code: reviewTagPairs[pair][1].code, words: second },
    ]);
}

// Bind the selected phrases to exactly what was shown. Legacy clients can
// submit built-in labels only. No client text is copied to the public review.
export function selectedTagWords(
  tags: readonly ReviewTag[],
  choices?: TagChoice[],
): TagWords | null {
  const selected = parseReviewTags(tags);
  if (!selected) return null;
  // Save the shopfront order, regardless of which phrase was clicked first.
  const words: TagWords = {};
  for (const item of visibleTagPairs(choices).flat()) {
    if (selected.includes(item.code)) words[item.code] = item.words;
  }
  return Object.keys(words).length === selected.length ? words : null;
}

export function tagConfirmation(
  tags: readonly ReviewTag[],
  choices?: TagChoice[],
) {
  const custom = selectedTagWords(tags, choices);
  // Only changes to the selected words require fresh confirmation.
  const defaults = selectedTagWords(tags);
  const saved = JSON.stringify(custom, [
    ...Object.keys(defaults ?? {}),
    'en',
    'ne',
  ]);
  return custom && saved !== JSON.stringify(defaults) ? saved : undefined;
}

// Only expose validated phrases for the selected codes. The receipt includes
// private information, so never return the receipt or a spread of its fields.
export function submittedTagWords(
  snapshot: string | null,
  tags: ReviewTag[],
): TagWords | undefined {
  if (!snapshot || !tags.length) return;
  try {
    const saved = JSON.parse(snapshot)?.reviewTagWords;
    if (saved === undefined) return;
    exact(saved, tags);
    const words: TagWords = {};
    for (const code of Object.keys(saved) as ReviewTag[])
      words[code] = translation(saved[code], 48);
    return words;
  } catch {
    return;
  }
}
