export type RecipientIdea = {
  id: string;
  name: string;
  nepali: string;
  tip: string;
  tipNe: string;
  search: string;
};

export const recipientDefaults: RecipientIdea[] = [
  {
    id: 'friend',
    name: 'A friend',
    nepali: 'साथी',
    tip: 'Think of a hobby you share, or something they use every day.',
    tipNe: 'सँगै गर्ने रमाइला काम वा साथीले दिनहुँ प्रयोग गर्ने सामान सम्झनुहोस्।',
    search: 'mug',
  },
  {
    id: 'family',
    name: 'Family',
    nepali: 'परिवार',
    tip: 'Try a favourite colour or something for their home.',
    tipNe: 'उहाँलाई मन पर्ने रङ वा घरमा चाहिने सामान रोज्नुहोस्।',
    search: 'cushion',
  },
  {
    id: 'colleague',
    name: 'A colleague',
    nepali: 'सहकर्मी',
    tip: 'Look for something useful for work or a shared space.',
    tipNe: 'काम गर्दा वा साझा ठाउँमा प्रयोग गर्न मिल्ने सामान हेर्नुहोस्।',
    search: 'notebook',
  },
  {
    id: 'child',
    name: 'A child',
    nepali: 'बालबालिका',
    tip: 'Check the age advice and small parts on the product page before buying.',
    tipNe: 'किन्नुअघि कुन उमेरका लागि हो र साना टुक्रा छन् कि छैनन् हेर्नुहोस्।',
    search: '',
  },
  {
    id: 'group',
    name: 'A group',
    nepali: 'समूह',
    tip: 'Check how many pieces are in each set and how many you need.',
    tipNe: 'एउटा सेटमा कति वटा छन् र तपाईंलाई कति चाहिन्छ हेर्नुहोस्।',
    search: 'set',
  },
];

export const recipientLimits = {
  name: 40,
  nepali: 40,
  tip: 160,
  tipNe: 180,
  search: 40,
};
export const recipientLimit = 8;

export function parseRecipientIdeas(value: unknown): RecipientIdea[] {
  if (value === undefined)
    return recipientDefaults.map((item) => ({ ...item }));
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > recipientLimit
  )
    throw new RangeError(
      'Choose one to eight people or groups for the gift guide.',
    );
  const ids = new Set<string>(),
    names = new Set<string>(),
    nepaliNames = new Set<string>();
  return value.map((raw, index) => {
    const row = index + 1;
    if (
      !raw ||
      typeof raw !== 'object' ||
      Array.isArray(raw) ||
      Object.keys(raw).some(
        (key) => key !== 'id' && !Object.hasOwn(recipientLimits, key),
      ) ||
      typeof raw.id !== 'string' ||
      !/^[a-z][a-z0-9-]{0,39}$/.test(raw.id) ||
      ids.has(raw.id)
    )
      throw new RangeError(
        'Check gift choice ' + row + '. Refresh and try again.',
      );
    ids.add(raw.id);
    // A new English-only choice needs no translation. Keep a complete saved pair intact.
    const untranslated = raw.nepali === '' && raw.tipNe === '';
    const field = (key: keyof typeof recipientLimits) => {
      if (untranslated && (key === 'nepali' || key === 'tipNe')) return '';
      const text =
        typeof raw[key] === 'string' ? raw[key].normalize('NFC') : raw[key];
      if (
        typeof text !== 'string' ||
        text.length > recipientLimits[key] ||
        /[\p{Cc}\p{Zl}\p{Zp}<>\u202a-\u202e\u2066-\u2069]/u.test(text) ||
        (key !== 'search' && !/\p{L}/u.test(text))
      )
        throw new RangeError(
          'Check the short names and tips for gift choice ' + row + '.',
        );
      return text.trim();
    };
    const name = field('name'),
      nepali = field('nepali');
    if (names.has(name.toLowerCase()) || (nepali && nepaliNames.has(nepali)))
      throw new RangeError('Give each gift choice a different name.');
    names.add(name.toLowerCase());
    if (nepali) nepaliNames.add(nepali);
    const search = field('search');
    if (search && !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} -]*$/u.test(search))
      throw new RangeError(
        'Use only words, numbers, spaces and dashes in the search for gift choice ' +
          row +
          '.',
      );
    return {
      id: raw.id,
      name,
      nepali,
      tip: field('tip'),
      tipNe: field('tipNe'),
      search,
    };
  });
}
