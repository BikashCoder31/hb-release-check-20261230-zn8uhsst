import type { PackingList, Rule } from './features';

export type ExtraStep = {
  text: string;
  categoryId: string | null;
  optional: boolean;
};
export type PackingScope = {
  packingExamples?: Rule['packingExamples'];
  steps: ExtraStep[];
  items: { id: string; category: string | null }[];
};

export function parseExtraSteps(
  value: unknown,
  required: string[],
): ExtraStep[] {
  if (!Array.isArray(value) || value.length > 8)
    throw new RangeError('Use up to 8 extra steps.');
  const labels = new Set(required);
  return value.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      Object.keys(item).some(
        (k) => !['text', 'categoryId', 'optional'].includes(k),
      )
    )
      throw new RangeError('Check the extra packing steps.');
    const { categoryId, text, optional } = item as ExtraStep;
    if (
      (categoryId !== null &&
        (typeof categoryId !== 'string' ||
          !categoryId.trim() ||
          categoryId.length > 150)) ||
      typeof optional !== 'boolean' ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 140 ||
      /[\p{Cc}<>]/u.test(text)
    )
      throw new RangeError(
        'Choose a category or all items. Write a short step of up to 140 characters.',
      );
    if (labels.has(text.trim()))
      throw new RangeError('Remove repeated packing steps.');
    labels.add(text.trim());
    return { text: text.trim(), categoryId, optional };
  });
}
export function stepsForItems(
  base: PackingList | undefined,
  scope: PackingScope | undefined,
  ids: string[],
) {
  if (!base || !scope?.steps.length) return base;
  const categories = new Set(
    scope.items
      .filter((row) => ids.includes(row.id))
      .map((row) => row.category),
  );
  const steps = scope.steps.filter(
    (step) => step.categoryId === null || categories.has(step.categoryId),
  );
  const optional = steps
    .filter((step) => step.optional)
    .map((step) => step.text);
  return {
    ...base,
    checks: [
      ...base.checks,
      ...steps.filter((step) => !step.optional).map((step) => step.text),
    ],
    ...(optional.length ? { optional } : {}),
  };
}
export function activeStepCategories(rule: Rule) {
  return [
    ...new Set([
      ...(rule.extraSteps?.flatMap((s) =>
        s.categoryId ? [s.categoryId] : [],
      ) ?? []),
      ...(rule.fragileCategories ?? []),
    ]),
  ];
}

export type PreparationCalendar = {
  codReminder: number;
  codEscalation: number;
  paidReminder: number;
  paidEscalation: number;
  opens: number;
  closes: number;
  days: number[];
  holidays: string[];
};
export type PrintDefaults = {
  size: 'A4' | 'A5' | 'thermal';
  copies: number;
  language: 'en' | 'ne';
  giftCard: boolean;
  handover: boolean;
};
export type InvoicePrint = Pick<PrintDefaults, 'size' | 'copies'>;
export const invoicePrintDefaults: InvoicePrint = { size: 'A4', copies: 1 };
export type FulfilmentFields = {
  calendar?: PreparationCalendar;
  printing?: PrintDefaults;
  invoicePrint?: InvoicePrint;
  fragileCategories?: string[];
  photoRupees?: number;
  preparationLimit?: number;
};

export const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const calendarDefaults: PreparationCalendar = {
  codReminder: 3,
  codEscalation: 9,
  paidReminder: 2,
  paidEscalation: 8,
  opens: 0,
  closes: 24,
  days: [0, 1, 2, 3, 4, 5, 6],
  holidays: [],
};
export const printDefaults: PrintDefaults = {
  size: 'A4',
  copies: 1,
  language: 'en',
  giftCard: false,
  handover: false,
};
export function isFulfilmentField(key: string, k: string) {
  return (
    (key === 'preparationCalendar' && k === 'calendar') ||
    (key === 'packingSlips' && k === 'printing') ||
    (key === 'invoicePrinting' && k === 'invoicePrint') ||
    (key === 'packingPhotos' &&
      ['fragileCategories', 'photoRupees'].includes(k)) ||
    (key === 'bulkPreparation' && k === 'preparationLimit')
  );
}
function range(n: number, min: number, max: number) {
  return Number.isInteger(n) && n >= min && n <= max;
}
function exact(value: unknown, expected: object) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(expected).length &&
    Object.keys(expected).every((key) => Object.hasOwn(value, key))
  );
}
export function fulfilmentFields(
  key: string,
  value: FulfilmentFields = {},
): FulfilmentFields {
  const {
    calendar = calendarDefaults,
    printing = printDefaults,
    fragileCategories = [],
    photoRupees = 5000,
    preparationLimit = 5,
  } = value;
  if (key === 'preparationCalendar') {
    if (
      !exact(calendar, calendarDefaults) ||
      !range(calendar.opens, 0, 23) ||
      !range(calendar.closes, calendar.opens + 1, 24) ||
      !range(calendar.codReminder, 1, 6) ||
      !range(calendar.paidReminder, 1, 6) ||
      !range(calendar.codEscalation, calendar.codReminder + 1, 12) ||
      !range(calendar.paidEscalation, calendar.paidReminder + 1, 12)
    )
      throw new RangeError(
        'Choose opening and closing hours. Remind in 1 to 6 hours and alert staff later, within 12 hours.',
      );
    const { days, holidays } = calendar;
    if (
      !Array.isArray(days) ||
      !days.length ||
      days.length > 7 ||
      new Set(days).size !== days.length ||
      days.some((day) => !range(day, 0, 6))
    )
      throw new RangeError('Choose at least one working day.');
    if (
      !Array.isArray(holidays) ||
      holidays.length > 50 ||
      new Set(holidays).size !== holidays.length ||
      holidays.some(
        (d) =>
          typeof d !== 'string' ||
          !/^\d{4}-\d\d-\d\d$/.test(d) ||
          !Number.isFinite(Date.parse(d)) ||
          new Date(d).toISOString().slice(0, 10) !== d,
      )
    )
      throw new RangeError('Choose up to 50 different holiday dates.');
    return {
      calendar: {
        ...calendar,
        days: [...days].sort((a, b) => a - b),
        holidays: [...holidays].sort(),
      },
    };
  }
  if (key === 'packingPhotos') {
    if (
      !range(photoRupees, 1, 10000000) ||
      !Array.isArray(fragileCategories) ||
      fragileCategories.length > 40 ||
      new Set(fragileCategories).size !== fragileCategories.length ||
      fragileCategories.some(
        (id) => typeof id !== 'string' || !id.trim() || id.length > 150,
      )
    )
      throw new RangeError(
        'Choose up to 40 fragile categories and a whole amount from Rs 1 to 10,000,000.',
      );
    return { fragileCategories: [...fragileCategories].sort(), photoRupees };
  }
  if (key === 'bulkPreparation') {
    if (!range(preparationLimit, 2, 10))
      throw new RangeError('Choose 2 to 10 orders at a time.');
    return { preparationLimit };
  }
  if (key === 'packingSlips') {
    if (
      !exact(printing, printDefaults) ||
      !['A4', 'A5', 'thermal'].includes(printing.size) ||
      !['en', 'ne'].includes(printing.language) ||
      !range(printing.copies, 1, 3) ||
      typeof printing.giftCard !== 'boolean' ||
      typeof printing.handover !== 'boolean'
    )
      throw new RangeError(
        'Choose a paper size, a language and 1 to 3 copies.',
      );
    return { printing: { ...printing } };
  }
  if (key === 'invoicePrinting') {
    const { invoicePrint = invoicePrintDefaults } = value;
    if (
      !exact(invoicePrint, invoicePrintDefaults) ||
      !['A4', 'A5', 'thermal'].includes(invoicePrint.size) ||
      !range(invoicePrint.copies, 1, 3)
    )
      throw new RangeError('Choose A4, A5 or thermal paper and 1 to 3 copies.');
    return { invoicePrint: { ...invoicePrint } };
  }
  return {};
}
export function fulfilmentSummary(
  rule: FulfilmentFields,
  categories?: readonly { id: string; nameEn: string }[],
) {
  const { calendar: c, printing: p, photoRupees, preparationLimit } = rule;
  if (rule.invoicePrint) {
    const { size, copies } = rule.invoicePrint;
    return (
      (size === 'thermal' ? 'Thermal · 100 × 150 mm' : size) +
      ' · Copies ' +
      copies
    );
  }
  if (c)
    return (
      'Remind seller / alert staff after ' +
      c.codReminder +
      ' / ' +
      c.codEscalation +
      ' hours for cash, ' +
      c.paidReminder +
      ' / ' +
      c.paidEscalation +
      ' hours for paid orders. ' +
      c.days.map((n) => dayNames[n]).join(', ') +
      ' · ' +
      c.opens +
      ':00–' +
      c.closes +
      ':00 Nepal time' +
      (c.holidays.length ? ' · Closed ' + c.holidays.join(', ') : '')
    );
  if (p)
    return (
      p.size +
      ' · ' +
      (p.language === 'ne' ? 'नेपाली' : 'English') +
      ' · Copies ' +
      p.copies +
      (p.giftCard ? ' · Gift card' : '') +
      (p.handover ? ' · Handover sheet' : '')
    );
  if (photoRupees)
    return (
      'Photo from Rs ' +
      photoRupees +
      ' per item line · Fragile categories ' +
      (rule.fragileCategories?.length
        ? rule.fragileCategories
            .map(
              (id) =>
                categories?.find((item) => item.id === id)?.nameEn ??
                (categories ? 'Unavailable category' : id),
            )
            .join(', ')
        : 'None')
    );
  if (preparationLimit) return 'Up to ' + preparationLimit + ' orders at once.';
  return '';
}
