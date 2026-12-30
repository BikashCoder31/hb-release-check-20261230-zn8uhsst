import { inspectLedger, ledgerReadiness } from '../operations/ledger-readiness';
import { checkoutCommitClock } from '../checkout/commit-policy-guards';
import { offerGuard } from '../products/offer-support';
import { nepalRewardDay } from './loyalty-policy';

export interface ReviewRule {
  reviewPoints?: number;
  reviewDailyPoints?: number;
  reviewTotalPoints?: number;
  reviewStartsAt?: number;
  reviewEndsAt?: number;
}

// These are additional gates on the funded loyalty programme. A settings
// change cannot create a ledger or a credit conversion rate.
export async function reviewLedgerPresent(db: D1Database) {
  const maria = (db as D1Database & { dialect?: string }).dialect === 'mariadb';
  const sql = maria
    ? "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='review_points_awards' AND TABLE_TYPE='BASE TABLE'"
    : "SELECT 1 FROM sqlite_master WHERE type='table' AND name='review_points_awards'";
  return !!(await db.prepare(sql).first());
}

export async function reviewPostingReady(db: D1Database) {
  return (await ledgerReadiness(db, 'reviews')) === 'ready';
}

// Use the same award totals for the Control Centre and for posting.
// Earlier awards count even when a Super Admin changes the limits.
const reviewTotal =
  'COALESCE((SELECT SUM(awarded_points) FROM review_points_awards),0)';
const reviewDay =
  'COALESCE((SELECT SUM(awarded_points) FROM review_points_awards WHERE local_date=?),0)';

export interface ReviewFundingStatus {
  reviewIssued?: { today: number; total: number };
  state:
    | 'unavailable'
    | 'paused'
    | 'upcoming'
    | 'ended'
    | 'exhausted'
    | 'active';
  startsAt: number | null;
  endsAt: number | null;
  nextDayAt: number;
  dailyLimit: number;
  totalLimit: number;
  availableToday: number;
  availableTotal: number;
}

export async function reviewFundingStatus(
  db: D1Database,
  now = Date.now(),
): Promise<ReviewFundingStatus> {
  const unavailable: ReviewFundingStatus = {
    state: 'unavailable',
    startsAt: null,
    endsAt: null,
    nextDayAt: 0,
    dailyLimit: 0,
    totalLimit: 0,
    availableToday: 0,
    availableTotal: 0,
  };
  try {
    const { reviewLoyaltyBudget } = await import('../db/repositories/loyalty');
    const { row } = await reviewLoyaltyBudget(db, now);
    if (
      !row.enabled ||
      row.schedule_blocked_reason ||
      row.starts_at === null ||
      row.ends_at === null ||
      row.lifetime_budget_points === null ||
      row.daily_budget_points === null ||
      row.points_per_block < 1 ||
      row.credit_paisa_per_block < 1
    )
      return unavailable;
    const day = nepalRewardDay(now);
    let reviewIssued: ReviewFundingStatus['reviewIssued'];
    if (await reviewLedgerPresent(db)) {
      const awards = await db
        .prepare(`SELECT ${reviewDay} AS today, ${reviewTotal} AS total`)
        .bind(day.localDate)
        .first<{ today: number; total: number }>();
      const today = Number(awards?.today);
      const total = Number(awards?.total);
      if (
        !Number.isSafeInteger(today) ||
        !Number.isSafeInteger(total) ||
        today < 0 ||
        total < today
      )
        return unavailable;
      reviewIssued = { today, total };
    }
    const availableTotal = Math.max(
      0,
      row.lifetime_budget_points - row.issued_points,
    );
    const availableToday = Math.min(
      availableTotal,
      Math.max(0, row.daily_budget_points - row.issued_today_points),
    );
    const state = row.paused
      ? 'paused'
      : now < row.starts_at
        ? 'upcoming'
        : now >= row.ends_at
          ? 'ended'
          : availableToday < 1
            ? 'exhausted'
            : 'active';
    return {
      state,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      nextDayAt: day.nextClaimAt,
      reviewIssued,
      dailyLimit: row.daily_budget_points,
      totalLimit: row.lifetime_budget_points,
      availableToday,
      availableTotal,
    };
  } catch {
    return unavailable;
  }
}

export async function reviewFundingPlan(
  db: D1Database,
  rule: ReviewRule,
  now: number,
) {
  const {
    reviewPoints: award,
    reviewDailyPoints: daily,
    reviewTotalPoints: total,
    reviewStartsAt: start,
    reviewEndsAt: end,
  } = rule;
  if (
    !award ||
    !daily ||
    !total ||
    start === undefined ||
    end === undefined ||
    ![award, daily, total, start, end].every(Number.isSafeInteger) ||
    award < 1 ||
    daily < award ||
    total < daily ||
    start < 0 ||
    end <= start ||
    end <= now
  )
    return null;
  try {
    const ledger = await inspectLedger(db, 'reviews');
    if (ledger.state !== 'ready') return null;
    const { reviewLoyaltyBudget } = await import('../db/repositories/loyalty');
    const state = await reviewLoyaltyBudget(db, Math.min(now, Date.now()));
    const { row, stored, promotion } = state;
    if (row.paused || !row.enabled || row.schedule_blocked_reason) return null;
    const effective = Math.max(start, now);
    const { localDate, nextClaimAt } = nepalRewardDay(effective);
    const clock = checkoutCommitClock(db);
    // The same snapshot and remaining amounts gate setup, the opt-in and
    // the actual claim. The offer itself never reserves or spends points.
    const condition = `EXISTS(SELECT 1 FROM loyalty_config c JOIN loyalty_revisions r ON r.revision=?
      WHERE c.id='default' AND c.current_revision=? AND c.version=? AND c.paused=?
      AND r.enabled=1 AND r.points_per_block>0 AND r.credit_paisa_per_block>0
      AND r.starts_at<=? AND r.ends_at>=?
      AND ${
        promotion
          ? 'c.scheduled_revision=? AND c.scheduled_for=? AND c.scheduled_unpause=1 AND c.scheduled_for<=' +
            clock
          : '(c.scheduled_for IS NULL OR (c.scheduled_for>? AND c.scheduled_for>' +
            clock +
            '))'
      }
      AND r.daily_budget_points>=? AND r.lifetime_budget_points>=?
      AND ?<=r.lifetime_budget_points-c.issued_points
      AND ?<=r.daily_budget_points-COALESCE((SELECT issued_points FROM loyalty_day_issuance WHERE local_date=?),0)
      AND ?<=?-${reviewTotal}
      AND ?<=?-${reviewDay})`;
    const params = [
      row.current_revision,
      stored.current_revision,
      stored.version,
      stored.paused,
      effective,
      end,
      ...(promotion
        ? [promotion.revision, promotion.scheduledFor]
        : [effective]),
      daily,
      total,
      award,
      award,
      localDate,
      award,
      total,
      award,
      daily,
      localDate,
    ];
    if (
      !(await db
        .prepare('SELECT 1 WHERE ' + condition)
        .bind(...params)
        .first())
    )
      return null;
    return {
      revision: row.current_revision,
      guards: () =>
        offerGuard(
          db,
          condition + ' AND ' + clock + '<? AND ' + ledger.condition,
          [...params, Math.min(nextClaimAt, end), ...ledger.params],
        ),
      publishDue: state.publishDue,
    };
  } catch {
    return null;
  }
}

export async function reviewFundingGuards(
  db: D1Database,
  rule: ReviewRule,
  now: number,
) {
  return (await reviewFundingPlan(db, rule, now))?.guards() ?? null;
}

export async function reviewRewardsReady(
  db: D1Database,
  rule: ReviewRule,
  now: number,
) {
  return !!(await reviewFundingPlan(db, rule, now));
}
