/**
 * Notification outbox rollout cutoff + fulfillment customer leg (no FCM / DB / workers).
 */
import assert from 'assert';
import {
  evaluateNotificationOutboxRolloutSync,
  getNotificationOutboxRolloutCutoffFromEnv,
  IMMEDIATE_OUTBOX_DISPATCH_GRACE_MS,
  isNotificationOutboxRecoveryAllowed,
  isOrderWithinNotificationOutboxRolloutSync,
  orderNotificationRolloutAnchor,
  resolveFulfillmentCustomerPlacementStatus,
  NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV,
  resetNotificationOutboxRolloutSettingCache,
} from '../src/utils/payment/notificationOutboxRollout';
import {
  ROLLOUT_EXCLUDED_LAST_ERROR,
  ROLLOUT_EXCLUDED_OUTBOX_STATUS,
} from '../src/utils/payment/notificationOutboxRolloutClosure';

function testRolloutAnchor() {
  const confirmed = new Date('2026-12-07T10:00:00.000Z');
  const created = new Date('2026-12-06T00:00:00.000Z');
  assert.strictEqual(
    orderNotificationRolloutAnchor({ confirmed, created_at: created }).getTime(),
    confirmed.getTime()
  );
  assert.strictEqual(
    orderNotificationRolloutAnchor({ confirmed: null, created_at: created }).getTime(),
    created.getTime()
  );
  console.log('OK rollout anchor prefers confirmed');
}

function testRolloutEligibilityWithCutoff() {
  const cutoff = new Date('2026-12-07T12:00:00.000Z');
  const before = { confirmed: new Date('2026-12-07T11:00:00.000Z'), created_at: null };
  const after = { confirmed: new Date('2026-12-07T13:00:00.000Z'), created_at: null };
  assert.strictEqual(
    isOrderWithinNotificationOutboxRolloutSync(before, cutoff),
    false,
    'worker before cutoff'
  );
  assert.strictEqual(
    isOrderWithinNotificationOutboxRolloutSync(after, cutoff),
    true,
    'worker after cutoff'
  );
  console.log('OK rollout eligibility vs cutoff');
}

function testMissingCutoffFailsClosedForWorker() {
  const stale = {
    confirmed: new Date('2026-09-01T19:36:07.000Z'),
    created_at: new Date('2026-09-01T19:32:38.000Z'),
  };
  const worker = evaluateNotificationOutboxRolloutSync(stale, null, 'reconciliation_worker');
  assert.strictEqual(worker.eligible, false);
  assert.strictEqual(worker.reason, 'rollout_cutoff_missing');
  assert.strictEqual(isNotificationOutboxRecoveryAllowed(null), false);
  console.log('OK missing cutoff blocks worker replay (order 100183 class)');
}

function testMissingCutoffAllowsFreshImmediatePlacement() {
  const now = new Date();
  const fresh = { confirmed: now, created_at: now };
  const immediate = evaluateNotificationOutboxRolloutSync(fresh, null, 'immediate');
  assert.strictEqual(immediate.eligible, true);
  const stale = {
    confirmed: new Date('2026-09-01T19:36:07.000Z'),
    created_at: null,
  };
  const blocked = evaluateNotificationOutboxRolloutSync(stale, null, 'immediate');
  assert.strictEqual(blocked.eligible, false);
  assert.strictEqual(blocked.reason, 'rollout_cutoff_missing_stale_order');
  console.log('OK missing cutoff still allows immediate fresh orders only');
}

function testRecoveryAllowedGuard() {
  assert.strictEqual(isNotificationOutboxRecoveryAllowed(new Date('2026-12-07T00:00:00.000Z')), true);
  assert.strictEqual(isNotificationOutboxRecoveryAllowed(null), false);
  assert.strictEqual(isNotificationOutboxRecoveryAllowed(new Date(NaN)), false);
  console.log('OK recovery allowed only with valid cutoff');
}

function testEnvCutoffOverride() {
  const prev = process.env[NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV];
  process.env[NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV] = '2026-12-07T18:00:00.000Z';
  resetNotificationOutboxRolloutSettingCache();
  const parsed = getNotificationOutboxRolloutCutoffFromEnv();
  assert.ok(parsed);
  assert.strictEqual(parsed!.toISOString(), '2026-12-07T18:00:00.000Z');
  if (prev === undefined) delete process.env[NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV];
  else process.env[NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV] = prev;
  resetNotificationOutboxRolloutSettingCache();
  console.log('OK env rollout cutoff parse');
}

function testPlacementStatusNeverHandover() {
  assert.strictEqual(
    resolveFulfillmentCustomerPlacementStatus({ order_status: 'handover' }),
    'confirmed'
  );
  assert.strictEqual(
    resolveFulfillmentCustomerPlacementStatus({ order_status: 'delivered' }),
    'confirmed'
  );
  assert.strictEqual(
    resolveFulfillmentCustomerPlacementStatus({ order_status: 'processing' }),
    'processing'
  );
  console.log('OK fulfillment placement status not lifecycle');
}

function testRolloutExcludedConstants() {
  assert.strictEqual(ROLLOUT_EXCLUDED_OUTBOX_STATUS, 'rollout_excluded');
  assert.ok(ROLLOUT_EXCLUDED_LAST_ERROR.includes('rollout'));
  console.log('OK rollout excluded outbox markers');
}

function testImmediateGraceConstant() {
  assert.ok(IMMEDIATE_OUTBOX_DISPATCH_GRACE_MS >= 60_000);
  console.log('OK immediate grace window configured');
}

function main() {
  testRolloutAnchor();
  testRolloutEligibilityWithCutoff();
  testMissingCutoffFailsClosedForWorker();
  testMissingCutoffAllowsFreshImmediatePlacement();
  testRecoveryAllowedGuard();
  testEnvCutoffOverride();
  testPlacementStatusNeverHandover();
  testRolloutExcludedConstants();
  testImmediateGraceConstant();
  console.log('All notification outbox rollout tests passed');
}

main();