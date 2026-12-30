// Keep the published form as the source of wording until a shop heading
// is explicitly set. The form still owns the fields, help and validation.
export const quickFilterOrder = [
  'ready',
  'verifiedOrigin',
  'price',
  'category',
  'brand',
  'material',
  'size',
  'occasion',
] as const;
export type FilterGroupKey = (typeof quickFilterOrder)[number];
export const fullFilterOrder: readonly FilterGroupKey[] = [
  'price',
  'ready',
  'verifiedOrigin',
  'material',
  'brand',
  'size',
  'occasion',
  'category',
];
export const filterLabelDefaults = {
  q: { en: '', ne: '' },
  sort: { en: '', ne: '' },
  category: { en: '', ne: '' },
  occasion: { en: '', ne: '' },
  minimum_price_npr: { en: '', ne: '' },
  ready: { en: 'Ready to dispatch', ne: '' },
  verifiedOrigin: { en: 'Verified origin', ne: '' },
  price: { en: 'Price', ne: '' },
  maxPrice: { en: 'Maximum price in NPR', ne: '' },
  brand: { en: 'Brand', ne: '' },
  material: { en: 'Checked material', ne: 'जाँचिएको सामग्री' },
  size: { en: 'Size', ne: '' },
};
export type FilterLabelKey = keyof typeof filterLabelDefaults;
export type FilterLabels = typeof filterLabelDefaults;
export type FilterDisplay = {
  // Keep each existing layout until an owner chooses a shared order.
  order: FilterGroupKey[] | null;
  labels: FilterLabels;
};
export type CatalogSettings = {
  filterDisplay?: FilterDisplay;
  relatedLimit?: number;
};
export const relatedDefault = 4;
export const relatedMaximum = 12;
export const labelLimit = 48;
const labelKeys = Object.keys(filterLabelDefaults) as FilterLabelKey[];
const inherited: Partial<Record<FilterLabelKey, string>> = {
  q: 'Search',
  sort: 'Sort',
  category: 'Category',
  occasion: 'Occasion',
  minimum_price_npr: 'Minimum price in NPR',
};
export const filterTitle = (key: FilterLabelKey) =>
  inherited[key] ?? filterLabelDefaults[key].en;

export function filterLabel(
  labels: FilterLabels,
  key: FilterLabelKey,
  full = false,
  published = filterTitle(key),
) {
  const { en, ne } = labels[key];
  // Keep the compact chips short. The expanded filters show both languages.
  return full && ne ? (en || published) + ' · ' + ne : en || published;
}

function hasKeys(value: unknown, expected: string[]) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}
function parseDisplay(display?: FilterDisplay): FilterDisplay {
  if (display === undefined)
    display = { order: null, labels: filterLabelDefaults };
  if (
    !hasKeys(display, ['labels', 'order']) ||
    !hasKeys(display.labels, labelKeys)
  )
    throw new RangeError('Check the names of the shop filters.');
  const { order } = display;
  if (
    order !== null &&
    (!Array.isArray(order) ||
      order.length !== quickFilterOrder.length ||
      !quickFilterOrder.every((key) => order.includes(key)))
  )
    throw new RangeError('Include each shop filter once.');
  const labels = {} as FilterLabels;
  const seen = new Set<string>();
  for (const key of labelKeys) {
    const pair = display.labels[key];
    const field = filterTitle(key);
    if (!hasKeys(pair, ['en', 'ne']))
      throw new RangeError('Check the names for ' + field + '.');
    function clean(text: string, optional: boolean) {
      if (
        typeof text === 'string' &&
        text.length <= labelLimit &&
        !/[\p{Cc}\p{Zl}\p{Zp}<>\u202a-\u202e\u2066-\u2069]/u.test(text)
      ) {
        const name = text.trim().normalize('NFC');
        if (
          (optional && !name) ||
          (/\p{L}/u.test(name) && name.length <= labelLimit)
        )
          return name;
      }
      throw new RangeError(
        'Check ' +
          field +
          '. Use a short name, up to ' +
          labelLimit +
          ' letters.',
      );
    }
    const en = clean(pair.en, Object.hasOwn(inherited, key)),
      ne = clean(pair.ne, true);
    const name = (en || field).toLowerCase();
    if (seen.has(name))
      throw new RangeError('Give each shop filter a different name.');
    seen.add(name);
    labels[key] = { en, ne };
  }
  return { order: order && [...order], labels };
}

export function catalogField(key: string, field: string) {
  return (
    (key === 'discoveryFilters' && field === 'filterDisplay') ||
    (key === 'relatedListings' && field === 'relatedLimit')
  );
}
export function catalogSettings(
  key: string,
  value?: CatalogSettings,
): CatalogSettings {
  if (key === 'discoveryFilters')
    return { filterDisplay: parseDisplay(value?.filterDisplay) };
  if (key !== 'relatedListings') return {};
  const { relatedLimit = relatedDefault } = value ?? {};
  if (
    !Number.isSafeInteger(relatedLimit) ||
    relatedLimit < 1 ||
    relatedLimit > relatedMaximum
  )
    throw new RangeError('Choose 1 to ' + relatedMaximum + ' other products.');
  return { relatedLimit };
}
