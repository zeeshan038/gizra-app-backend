/**
 * Shared Israel TZ helpers (extracted for monthly; weekly re-exports via israelWeek).
 */
const weekdayMap: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekdayIndex: number;
};

export function parseZonedPartsForTz(instant: Date, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    weekday: 'short',
  });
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

export function zonedLocalMidnightToUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string
): Date {
  let guessMs = Date.UTC(year, month - 1, day, 12, 0, 0);
  for (let attempt = 0; attempt < 10; attempt++) {
    const p = parseZonedPartsForTz(new Date(guessMs), timeZone);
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