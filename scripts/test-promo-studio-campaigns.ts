/**
 * Promo Studio campaigns — unit tests (no DB).
 * Run: npm run test:promo-studio-campaigns
 */
import {
  assertCampaignTransition,
  effectivePromoStudioCampaignStatus,
  isPromoStudioCampaignLive,
} from '../src/utils/promoStudio/campaignLifecycle';

let failures = 0;

function pass(name: string) {
  console.log(`  ✓ ${name}`);
}

function fail(name: string, detail: string) {
  console.log(`  ✗ ${name} — ${detail}`);
  failures += 1;
}

function assertOk(name: string, ok: boolean, detail = '') {
  if (ok) pass(name);
  else fail(name, detail);
}

try {
  assertCampaignTransition('draft', 'pending');
  pass('draft -> pending allowed');
} catch {
  fail('draft -> pending allowed', 'threw');
}

try {
  assertCampaignTransition('pending', 'active');
  pass('pending -> active allowed');
} catch {
  fail('pending -> active allowed', 'threw');
}

try {
  assertCampaignTransition('draft', 'active');
  fail('draft -> active blocked', 'should throw');
} catch {
  pass('draft -> active blocked');
}

const past = new Date(Date.now() - 60_000);
const future = new Date(Date.now() + 86_400_000);

assertOk(
  'active future expiry is live',
  isPromoStudioCampaignLive({ status: 'active', expires_at: future })
);
assertOk(
  'active past expiry not live',
  !isPromoStudioCampaignLive({ status: 'active', expires_at: past })
);
assertOk(
  'effective status expired when past',
  effectivePromoStudioCampaignStatus({ status: 'active', expires_at: past }) === 'expired'
);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll promo-studio campaign unit tests passed.');