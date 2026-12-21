/**
 * Unit tests for Phase 2 monthly leaderboard (no DB required for pure cases).
 */
import { computeCompetitionRanks, resolveWinnerStatus } from '../src/utils/deliveryman/monthlyLeaderboard/rankings';
import { israelMonthBoundsForInstant } from '../src/utils/deliveryman/monthlyLeaderboard/israelMonth';
import { isEligibleOrderForMonthlyCredit } from '../src/utils/deliveryman/monthlyLeaderboard/eligibility';

let failures = 0;

function ok(name: string, cond: boolean, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
    failures += 1;
  }
}

console.log('\n1. Competition ranks & ties\n');
{
  const ranked = computeCompetitionRanks([
    { delivery_man_id: 1n, delivery_count: 10, name: 'A' },
    { delivery_man_id: 2n, delivery_count: 10, name: 'B' },
    { delivery_man_id: 3n, delivery_count: 8, name: 'C' },
  ]);
  ok('two tied for first', ranked.filter((r) => r.rank === 1).length === 2);
  ok('third is rank 3', ranked.find((r) => r.delivery_man_id === 3)?.rank === 3);
  const tie = resolveWinnerStatus(ranked, true);
  ok('tie pending review', tie.grantStatus === 'tie_pending_review');
  ok('no auto winner on tie', tie.winnerDmId == null);
}

console.log('\n2. Single winner\n');
{
  const ranked = computeCompetitionRanks([
    { delivery_man_id: 1n, delivery_count: 5, name: 'A' },
    { delivery_man_id: 2n, delivery_count: 4, name: 'B' },
  ]);
  const w = resolveWinnerStatus(ranked, true);
  ok('pending approval', w.grantStatus === 'pending_approval');
  ok('winner id', w.winnerDmId === 1);
}

console.log('\n3. Zero deliveries\n');
{
  const w = resolveWinnerStatus([], true);
  ok('no deliveries status', w.winnerStatus === 'no_deliveries');
}

console.log('\n4. Israel month bounds (December 2026)\n');
{
  const dec = israelMonthBoundsForInstant(new Date('2026-12-15T12:00:00.000Z'));
  ok('month key', dec.monthKey === '2026-12');
  ok('half-open range', dec.monthStartsAt < dec.monthEndsAt);
}

console.log('\n5. Order eligibility\n');
{
  ok('delivery delivered', isEligibleOrderForMonthlyCredit({ order_type: 'delivery', order_status: 'delivered' }));
  ok('pos excluded', !isEligibleOrderForMonthlyCredit({ order_type: 'pos', order_status: 'delivered' }));
  ok('cancelled excluded', !isEligibleOrderForMonthlyCredit({ order_type: 'delivery', order_status: 'canceled' }));
}

console.log(`\n${failures === 0 ? 'All tests passed' : `${failures} failed`}\n`);
process.exit(failures === 0 ? 0 : 1);