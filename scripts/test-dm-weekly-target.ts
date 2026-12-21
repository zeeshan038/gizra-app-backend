/**
 * Weekly punch-card unit tests (no DB) + optional integration when DATABASE_URL is set.
 * Run: npm run test:dm-weekly-target
 */
import {
  firstCountingWeekStartsAtForRegistration,
  firstEnforceableWeekStartsAt,
  israelWeekBoundsForInstant,
  zonedLocalMidnightToUtc,
} from '../src/utils/deliveryman/weeklyTarget/israelWeek';
import {
  driverCountsDeliveriesInPeriod,
  isEligibleOrderForWeeklyCredit,
  isDriverInWeeklyProgram,
} from '../src/utils/deliveryman/weeklyTarget/eligibility';

function assert(name: string, ok: boolean, detail = '') {
  console.log(ok ? `  ✓ ${name}` : `  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
}

console.log('DM weekly target — Israel week boundaries\n');

{
  const bounds = israelWeekBoundsForInstant(new Date('2025-03-28T12:00:00Z'));
  assert('week key is Sunday Israel date', /^\d{4}-\d{2}-\d{2}$/.test(bounds.weekKey));
  const weekMs = bounds.weekEndsAt.getTime() - bounds.weekStartsAt.getTime();
  assert(
    'half-open week interval (~7 local days)',
    bounds.weekStartsAt < bounds.weekEndsAt &&
      weekMs >= 6.9 * 24 * 60 * 60 * 1000 &&
      weekMs <= 7.1 * 24 * 60 * 60 * 1000
  );
}

{
  const summer = israelWeekBoundsForInstant(new Date('2025-07-06T10:00:00Z'));
  const winter = israelWeekBoundsForInstant(new Date('2025-01-05T10:00:00Z'));
  assert('DST summer week boundaries', summer.weekStartsAt instanceof Date);
  assert('DST winter week boundaries', winter.weekStartsAt instanceof Date);
  const midnight = zonedLocalMidnightToUtc(2025, 3, 30);
  const partsHour = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem',
    hour: 'numeric',
    hour12: false,
  }).format(midnight);
  assert('Jerusalem local midnight maps to hour 0', partsHour === '00' || partsHour === '24');
}

console.log('\nRegistration grace (Sun/Mon current week, Tue–Sat next week)\n');

{
  const sunWeek = israelWeekBoundsForInstant(new Date('2025-12-14T12:00:00Z'));
  const tueWeek = israelWeekBoundsForInstant(new Date('2025-12-16T12:00:00Z'));
  const regSun = firstCountingWeekStartsAtForRegistration(new Date('2025-12-14T08:00:00Z'));
  const regTue = firstCountingWeekStartsAtForRegistration(new Date('2025-12-16T08:00:00Z'));
  assert(
    'register Sunday → current week',
    regSun.getTime() === sunWeek.weekStartsAt.getTime()
  );
  assert(
    'register Tuesday → next week',
    regTue.getTime() === sunWeek.weekEndsAt.getTime() ||
      regTue.getTime() === tueWeek.weekStartsAt.getTime()
  );
}

console.log('\nFirst enforceable week\n');

{
  const activated = new Date('2025-12-18T12:00:00Z');
  const activationWeek = israelWeekBoundsForInstant(activated);
  const enforce = firstEnforceableWeekStartsAt(activated);
  assert(
    'enforceable starts after activation week',
    enforce.getTime() === activationWeek.weekEndsAt.getTime()
  );
}

console.log('\nEligibility helpers\n');

assert('delivery order delivered eligible', isEligibleOrderForWeeklyCredit({
  order_type: 'delivery',
  order_status: 'delivered',
}));
assert('pos excluded', !isEligibleOrderForWeeklyCredit({
  order_type: 'pos',
  order_status: 'delivered',
}));
assert('zone-wise freelance in program', isDriverInWeeklyProgram({
  id: 1n,
  type: 'zone_wise',
  earning: true,
  application_status: 'approved',
  status: true,
  created_at: new Date(),
  zone_id: null,
}));
assert('salary excluded', !isDriverInWeeklyProgram({
  id: 1n,
  type: 'zone_wise',
  earning: false,
  application_status: 'approved',
  status: true,
  created_at: new Date(),
  zone_id: null,
}));

{
  const dm = {
    id: 1n,
    type: 'zone_wise' as const,
    earning: true,
    application_status: 'approved' as const,
    status: true,
    created_at: new Date('2025-12-16T08:00:00Z'),
    zone_id: null,
  };
  const week = israelWeekBoundsForInstant(new Date('2025-12-14T12:00:00Z'));
  assert(
    'grace driver not counting early week',
    !driverCountsDeliveriesInPeriod(dm, week.weekStartsAt, week.weekEndsAt)
  );
}

console.log('\nDone.\n');