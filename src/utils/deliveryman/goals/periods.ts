import { ISRAEL_TIMEZONE } from '../weeklyTarget/constants';
import { israelWeekBoundsForInstant } from '../weeklyTarget/israelWeek';
import { parseZonedPartsForTz, zonedLocalMidnightToUtc } from '../monthlyLeaderboard/israelTime';
import { israelMonthBoundsForInstant } from '../monthlyLeaderboard/israelMonth';
import type { GoalPeriodType } from './constants';

export type GoalPeriod = { key: string; startsAt: Date; endsAt: Date };

function monthStart(year: number, monthIndex: number): Date {
  // monthIndex is zero-based and may run past December.
  return zonedLocalMidnightToUtc(
    year + Math.floor(monthIndex / 12),
    (monthIndex % 12) + 1,
    1,
    ISRAEL_TIMEZONE
  );
}

/** Calendar period in Israel time containing `instant`, as `[startsAt, endsAt)`. */
export function goalPeriodForInstant(type: GoalPeriodType, instant: Date): GoalPeriod {
  if (type === 'weekly') {
    const w = israelWeekBoundsForInstant(instant);
    return { key: `W${w.weekKey}`, startsAt: w.weekStartsAt, endsAt: w.weekEndsAt };
  }
  if (type === 'monthly') {
    const m = israelMonthBoundsForInstant(instant);
    return { key: `M${m.monthKey}`, startsAt: m.monthStartsAt, endsAt: m.monthEndsAt };
  }
  const { year, month } = parseZonedPartsForTz(instant, ISRAEL_TIMEZONE);
  const length = type === 'quarterly' ? 3 : 6;
  const index = Math.floor((month - 1) / length);
  return {
    key: `${type === 'quarterly' ? 'Q' : 'H'}${year}-${index + 1}`,
    startsAt: monthStart(year, index * length),
    endsAt: monthStart(year, (index + 1) * length),
  };
}

/** `YYYY-MM-DD` of an instant in Israel. */
export function israelDateString(instant: Date): string {
  const p = parseZonedPartsForTz(instant, ISRAEL_TIMEZONE);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** Israel midnight at the start of `date`, or of the day after it. */
export function israelDayBoundary(date: string, dayOffset = 0): Date {
  const [y, m, d] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + dayOffset));
  return zonedLocalMidnightToUtc(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
    ISRAEL_TIMEZONE
  );
}

/** A reward can be approved once its period, or the whole goal, is over. */
export function approvableAt(periodEndsAt: Date, goalEndsAt: Date): Date {
  return periodEndsAt < goalEndsAt ? periodEndsAt : goalEndsAt;
}
