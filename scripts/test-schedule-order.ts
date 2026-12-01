/**
 * Unit smoke tests for schedule-order helpers (no DB).
 * Usage: npx ts-node scripts/test-schedule-order.ts
 */
import {
  computeCanSchedule,
  formatConsumerWeeklySchedules,
} from '../src/utils/consumer/scheduleOrder';
import {
  closedAvailability,
  isRestaurantOpenAtInstant,
  type WeeklyScheduleRow,
} from '../src/utils/consumer/restaurantAvailability';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`FAIL: ${msg}`);
}

const TZ = 'Asia/Jerusalem';

function slot(day: number, open: string, close: string): WeeklyScheduleRow {
  const [oh, om] = open.split(':').map(Number);
  const [ch, cm] = close.split(':').map(Number);
  return {
    day,
    opening_time: new Date(Date.UTC(1970, 0, 1, oh, om)),
    closing_time: new Date(Date.UTC(1970, 0, 1, ch, cm)),
  };
}

const sundayShift = [slot(0, '10:00', '22:00')];

function openAt(hour: number, minute: number, dayOffset = 0): Date {
  const base = new Date('2026-06-14T07:00:00.000Z');
  const shifted = new Date(base.getTime() + dayOffset * 86_400_000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  const y = Number(parts.find((p) => p.type === 'year')?.value);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const d = Number(parts.find((p) => p.type === 'day')?.value);
  const utcGuess = new Date(Date.UTC(y, m - 1, d, hour - 3, minute, 0));
  return utcGuess;
}

try {
  const formatted = formatConsumerWeeklySchedules(sundayShift);
  assert(formatted.length === 1 && formatted[0].opening_time === '10:00', 'format schedules');

  const pre = computeCanSchedule({
    globalScheduleEnabled: true,
    restaurantScheduleOn: true,
    availability: {
      ...closedAvailability(false),
      next_open_at: '2026-06-15T10:00:00+03:00',
    },
  });
  assert(pre.can_schedule && pre.preorder_available, 'preorder when closed with next_open');

  const atNoon = openAt(12, 30);
  assert(isRestaurantOpenAtInstant(atNoon, TZ, sundayShift), 'open inside shift');

  const atNight = openAt(23, 0);
  assert(!isRestaurantOpenAtInstant(atNight, TZ, sundayShift), 'closed outside shift');

  console.log('OK: schedule-order helper tests passed');
} catch (e) {
  console.error(e);
  process.exit(1);
}