/**
 * Promo Studio advertising credits — unit tests (no DB).
 * Run: npm run test:promo-studio-ad-credits
 */
import {
  applyConsumeReserved,
  applyCreditGrant,
  applyReleaseReserved,
  applyReserveOne,
  assertNonNegativeBalances,
} from '../src/utils/promoStudio/balanceRules';
import { freeTrialIdempotencyKey } from '../src/utils/promoStudio/constants';

let failures = 0;

function assert(name: string, ok: boolean, detail = '') {
  if (ok) console.log(`  ✓ ${name}`);
  else {
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
    failures += 1;
  }
}

console.log('Promo Studio ad credits — balance rules\n');

{
  let b = { available: 2, reserved: 0 };
  b = applyCreditGrant(b, 2);
  assert('grant increases available', b.available === 4 && b.reserved === 0);
  b = applyReserveOne(b);
  assert('reserve moves 1 to reserved', b.available === 3 && b.reserved === 1);
  b = applyReleaseReserved(b);
  assert('release returns credit', b.available === 4 && b.reserved === 0);
  b = applyReserveOne(b);
  b = applyConsumeReserved(b);
  assert('consume burns reserved', b.available === 3 && b.reserved === 0);
}

{
  let threw = false;
  try {
    applyReserveOne({ available: 0, reserved: 0 });
  } catch {
    threw = true;
  }
  assert('reserve fails at zero available', threw);
}

{
  let threw = false;
  try {
    applyConsumeReserved({ available: 5, reserved: 0 });
  } catch {
    threw = true;
  }
  assert('consume fails without reserved', threw);
}

{
  let threw = false;
  try {
    assertNonNegativeBalances({ available: -1, reserved: 0 });
  } catch {
    threw = true;
  }
  assert('non-negative guard', threw);
}

console.log('\nIdempotency key shape\n');
{
  const k = freeTrialIdempotencyKey(42);
  assert('free trial key stable', k === freeTrialIdempotencyKey(42));
  assert('free trial key includes restaurant id', k.includes('42'));
}

if (failures > 0) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nAll unit checks passed.');