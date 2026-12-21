import {
  parseZonedPartsForTz,
  zonedLocalMidnightToUtc,
} from './israelTime';
import { ISRAEL_TIMEZONE } from './constants';

export type IsraelMonthBounds = {
  monthKey: string;
  monthStartsAt: Date;
  monthEndsAt: Date;
};

function formatMonthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Israel local calendar month `[monthStartsAt, monthEndsAt)`. */
export function israelMonthBoundsForInstant(instant: Date): IsraelMonthBounds {
  const p = parseZonedPartsForTz(instant, ISRAEL_TIMEZONE);
  const monthStartsAt = zonedLocalMidnightToUtc(p.year, p.month, 1, ISRAEL_TIMEZONE);
  const nextMonth = p.month === 12 ? { year: p.year + 1, month: 1 } : { year: p.year, month: p.month + 1 };
  const monthEndsAt = zonedLocalMidnightToUtc(
    nextMonth.year,
    nextMonth.month,
    1,
    ISRAEL_TIMEZONE
  );
  return {
    monthKey: formatMonthKey(p.year, p.month),
    monthStartsAt,
    monthEndsAt,
  };
}

export function monthKeyFromParts(year: number, month: number): string {
  return formatMonthKey(year, month);
}