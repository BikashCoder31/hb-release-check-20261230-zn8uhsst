import type { PreparationCalendar } from '../control-centre/packing';

export const ORDER_RESPONSE_HOUR = 3_600_000;
export const preparationBlockers = new Set([
  'cancellation',
  'customer_clarification',
  'payment_dispute',
  'address_cod',
  'safety',
  'identity',
  'ownership',
  'carrier',
]);
export interface PreparationHold {
  startedAt: number;
  endedAt: number | null;
  reason: string;
  preventsPreparation: boolean;
}
const dayMs = 24 * ORDER_RESPONSE_HOUR;
const nepalOffset = (5 * 60 + 45) * 60000;

// An early reminder may count working hours. The ordinary limits still apply,
// including on holidays. Each open interval we need to visit is under 12 hours.
function windows(from: number, to: number, calendar: PreparationCalendar) {
  const spans: number[][] = [];
  for (
    let date = Math.floor((from + nepalOffset) / dayMs) * dayMs;
    date < to + nepalOffset;
    date += dayMs
  ) {
    const local = new Date(date);
    if (
      !calendar.days.includes(local.getUTCDay()) ||
      calendar.holidays.includes(local.toISOString().slice(0, 10))
    )
      continue;
    const start = Math.max(
      from,
      date - nepalOffset + calendar.opens * ORDER_RESPONSE_HOUR,
    );
    const end = Math.min(
      to,
      date - nepalOffset + calendar.closes * ORDER_RESPONSE_HOUR,
    );
    if (end > start) spans.push([start, end]);
  }
  return spans;
}

function remaining(
  now: number,
  elapsed: number,
  open: number[][],
  calendar?: PreparationCalendar,
  cash?: boolean,
) {
  let reminder = 6 * ORDER_RESPONSE_HOUR - elapsed;
  let escalation = 12 * ORDER_RESPONSE_HOUR - elapsed;
  if (calendar && escalation > 0) {
    const worked = open
      .flatMap(([a, b]) => windows(a, b, calendar))
      .reduce((n, [a, b]) => n + b - a, 0);
    const future = windows(now, now + escalation, calendar);
    function earlier(hours: number, limit: number) {
      let needed = hours * ORDER_RESPONSE_HOUR - worked;
      if (needed <= 0) return 0;
      for (const [a, b] of future) {
        if (needed <= b - a) return Math.min(limit, a - now + needed);
        needed -= b - a;
      }
      return limit;
    }
    reminder = earlier(
      cash ? calendar.codReminder : calendar.paidReminder,
      reminder,
    );
    escalation = earlier(
      cash ? calendar.codEscalation : calendar.paidEscalation,
      escalation,
    );
  }
  return { reminder, escalation };
}
/** Actual source facts only. Overlapping holds consume one interval, and never restart the original clock. */
export function evaluateResponseClock(input: {
  releasedAt: number | null;
  now: number;
  holds: readonly PreparationHold[];
  progressAt?: number | null;
  exceptionAt?: number | null;
  calendar?: PreparationCalendar;
  cash?: boolean;
}) {
  const { releasedAt, now } = input;
  if (!Number.isSafeInteger(now) || now < 0)
    throw new Error('An authoritative response time is required.');
  if (releasedAt === null)
    return {
      remindAt: null,
      escalateAt: null,
      released: false,
      elapsedMs: 0,
      paused: false,
      responded: false,
      reminderDue: false,
      escalationDue: false,
      checkpointDue: false,
    };
  if (!Number.isSafeInteger(releasedAt) || releasedAt < 0 || releasedAt > now)
    throw new Error('The original release time must precede this evaluation.');
  const relevant = input.holds.filter(
    (h) => h.preventsPreparation && preparationBlockers.has(h.reason),
  );
  for (const hold of relevant)
    if (
      !Number.isSafeInteger(hold.startedAt) ||
      hold.startedAt < 0 ||
      (hold.endedAt !== null &&
        (!Number.isSafeInteger(hold.endedAt) || hold.endedAt < hold.startedAt))
    )
      throw new Error('Retain valid actual hold history.');
  const intervals = relevant
    .map((h) => [
      Math.max(releasedAt, h.startedAt),
      Math.min(now, h.endedAt ?? now),
    ])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  let held = 0,
    start = releasedAt,
    end = releasedAt;
  const open: number[][] = [];
  for (const interval of intervals) {
    if (interval[0] > end) {
      held += end - start;
      open.push([end, interval[0]]);
      [start, end] = interval;
    } else end = Math.max(end, interval[1]);
  }
  held += end - start;
  if (end < now) open.push([end, now]);
  const elapsedMs = Math.max(0, now - releasedAt - held),
    paused = relevant.some(
      (h) => h.startedAt <= now && (h.endedAt === null || h.endedAt > now),
    ),
    responded = [input.progressAt, input.exceptionAt].some(
      (at) => at !== undefined && at !== null && at <= now,
    ),
    unanswered = !responded;
  const { reminder, escalation } = remaining(
    now,
    elapsedMs,
    open,
    input.calendar,
    input.cash,
  );
  const active = unanswered && !paused;
  return {
    released: true,
    elapsedMs,
    paused,
    responded,
    remindAt: active ? now + reminder : null,
    escalateAt: active ? now + escalation : null,
    reminderDue: active && reminder <= 0 && escalation > 0,
    escalationDue: active && escalation <= 0,
    checkpointDue: unanswered && now - releasedAt >= 24 * ORDER_RESPONSE_HOUR,
  };
}
