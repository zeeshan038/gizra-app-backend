import { ISRAEL_TIMEZONE } from './constants';

export type IsraelWeekBounds = {
  weekKey: string;
  weekStartsAt: Date;
  weekEndsAt: Date;
};

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekdayIndex: number;
};

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: ISRAEL_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  weekday: 'short',
});

const weekdayMap: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function parseZonedParts(instant: Date): ZonedParts {
  const parts = formatter.formatToParts(instant);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';

  const weekday = pick('weekday');
  return {
    year: Number(pick('year')),
    month: Number(pick('month')),
    day: Number(pick('day')),
    hour: Number(pick('hour')),
    minute: Number(pick('minute')),
    second: Number(pick('second')),
    weekdayIndex: weekdayMap[weekday] ?? 0,
  };
}

function formatWeekKey(year: number, month: number, day: number): string {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

/** Israel local calendar date at an instant (UTC midnight anchor for that local day). */
export function israelLocalDateAnchor(instant: Date): Date {
  const p = parseZonedParts(instant);
  return new Date(Date.UTC(p.year, p.month - 1, p.day, 12, 0, 0));
}

/** Sunday 00:00 Israel → next Sunday 00:00 Israel as UTC instants `[start, end)`. */
export function israelWeekBoundsForInstant(instant: Date): IsraelWeekBounds {
  const p = parseZonedParts(instant);
  const sundayAnchor = new Date(
    Date.UTC(p.year, p.month - 1, p.day - p.weekdayIndex, 12, 0, 0)
  );
  const startParts = parseZonedParts(sundayAnchor);
  const nextSundayAnchor = new Date(sundayAnchor.getTime() + 7 * 24 * 60 * 60 * 1000);
  const endParts = parseZonedParts(nextSundayAnchor);

  const weekStartsAt = zonedLocalMidnightToUtc(
    startParts.year,
    startParts.month,
    startParts.day
  );
  const weekEndsAt = zonedLocalMidnightToUtc(endParts.year, endParts.month, endParts.day);

  return {
    weekKey: formatWeekKey(startParts.year, startParts.month, startParts.day),
    weekStartsAt,
    weekEndsAt,
  };
}

/** Convert Israel local Y-M-D 00:00 to UTC Date (DST-aware iterative probe). */
export function zonedLocalMidnightToUtc(year: number, month: number, day: number): Date {
  let guessMs = Date.UTC(year, month - 1, day, 12, 0, 0);
  for (let attempt = 0; attempt < 10; attempt++) {
    const p = parseZonedParts(new Date(guessMs));
    if (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === 0 &&
      p.minute === 0 &&
      p.second === 0
    ) {
      return new Date(guessMs);
    }
    const localMinutes = p.hour * 60 + p.minute + p.second / 60;
    guessMs -= localMinutes * 60_000;
  }
  return new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
}

/** Registration grace: Sun/Mon → current week; Tue–Sat → following week. */
export function firstCountingWeekStartsAtForRegistration(registeredAt: Date): Date {
  const p = parseZonedParts(registeredAt);
  const currentWeek = israelWeekBoundsForInstant(registeredAt);
  if (p.weekdayIndex === 0 || p.weekdayIndex === 1) {
    return currentWeek.weekStartsAt;
  }
  return currentWeek.weekEndsAt;
}

/** First Israel week that may enforce auto-lock after feature activation (full week after activation week). */
export function firstEnforceableWeekStartsAt(activatedAt: Date): Date {
  const activationWeek = israelWeekBoundsForInstant(activatedAt);
  return activationWeek.weekEndsAt;
}

export function instantInHalfOpenRange(instant: Date, start: Date, end: Date): boolean {
  return instant.getTime() >= start.getTime() && instant.getTime() < end.getTime();
}