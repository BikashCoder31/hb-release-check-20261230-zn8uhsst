import { nepalDateTimeInput, parseNepalDateTime } from '../commission/rates';

export type Season = {
  groupName: string | null;
  groupOrder: number;
  starts: number | null;
  ends: number | null;
};

export const emptySeason: Season = { groupName: null, groupOrder: 0, starts: null, ends: null };

export function seasonWindow(season: Season) {
  if (season.starts === null || season.ends === null) return 'No dates set';
  return [season.starts, season.ends].map(at => nepalDateTimeInput(at).replace('T', ' ')).join(' to ') + ' Nepal time';
}

export function seasonFields(season: Season) {
  const [english, nepali = ''] = (season.groupName ?? '').split(' · ');
  return {
    english, nepali, order: String(season.groupOrder),
    from: season.starts === null ? '' : nepalDateTimeInput(season.starts),
    until: season.ends === null ? '' : nepalDateTimeInput(season.ends),
  };
}

export type SeasonInput = ReturnType<typeof seasonFields> & { reason: string };

export function readSeasonChange(value: unknown, previous: Season) {
  const keys = ['english', 'nepali', 'order', 'from', 'until', 'reason'];
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key) ||
        typeof (value as Record<string, unknown>)[key] !== 'string'))
    throw new RangeError('Check the occasion group and dates.');
  const input = value as SeasonInput;
  const english = input.english.trim();
  const nepali = input.nepali.trim();
  const groupName = [english, nepali].filter(Boolean).join(' · ') || null;
  if ((!english && nepali) || /[·<>\p{Cc}]/u.test(english + nepali) ||
      (groupName?.length ?? 0) > 80 || english.toLowerCase() === 'more occasions')
    throw new RangeError('Give the group a short English name. Both names together can use up to 80 characters.');
  if (!/^\d{1,6}$/.test(input.order) || Number(input.order) > 100000)
    throw new RangeError('Choose a group order from 0 to 100000.');
  // Keep the exact saved instant if an earlier entry includes seconds.
  const date = (text: string, old: number | null) => !text ? null :
    old !== null && nepalDateTimeInput(old) === text ? old : parseNepalDateTime(text);
  const starts = date(input.from, previous.starts);
  const ends = date(input.until, previous.ends);
  if ((starts === null) !== (ends === null) || (starts !== null && ends !== null && (starts < 0 || ends <= starts)))
    throw new RangeError('Choose both dates. The end must come after the start.');
  const reason = input.reason.trim();
  if (!reason || reason.length > 300 || /[\p{Cc}]/u.test(reason))
    throw new RangeError('Give a short reason for changing this gift season.');
  return { next: { groupName, groupOrder: Number(input.order), starts, ends }, reason };
}
