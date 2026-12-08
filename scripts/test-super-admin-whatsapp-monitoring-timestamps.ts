/**
 * Super Admin stuck / driver WhatsApp monitoring timestamp rules.
 */
import assert from 'assert';
import {
  resolveDriverWhatsappMonitoringStartedAt,
  resolveStuckOrderMonitoringStartedAt,
} from '../src/utils/whatsapp/superAdminWhatsappMonitoringTimestamps';

const t0 = new Date('2026-06-01T10:00:00Z');
const t1 = new Date('2026-06-02T12:00:00Z');

function testEnableTransitionResets() {
  const stuck = resolveStuckOrderMonitoringStartedAt({
    prevAlertsEnabled: false,
    nextAlertsEnabled: true,
    existingStartedAt: t0,
    now: t1,
  });
  assert.strictEqual(stuck?.toISOString(), t1.toISOString());

  const driver = resolveDriverWhatsappMonitoringStartedAt({
    prevNotificationsEnabled: false,
    nextNotificationsEnabled: true,
    existingStartedAt: t0,
    now: t1,
  });
  assert.strictEqual(driver?.toISOString(), t1.toISOString());
  console.log('OK disabled→enabled uses fresh now');
}

function testPreservesDuringUnrelatedUpdate() {
  const stuck = resolveStuckOrderMonitoringStartedAt({
    prevAlertsEnabled: true,
    nextAlertsEnabled: true,
    existingStartedAt: t0,
    now: t1,
  });
  assert.strictEqual(stuck?.toISOString(), t0.toISOString());

  const driver = resolveDriverWhatsappMonitoringStartedAt({
    prevNotificationsEnabled: true,
    nextNotificationsEnabled: true,
    existingStartedAt: t0,
    now: t1,
  });
  assert.strictEqual(driver?.toISOString(), t0.toISOString());
  console.log('OK stays enabled preserves existing timestamp');
}

function testDisableClears() {
  assert.strictEqual(
    resolveStuckOrderMonitoringStartedAt({
      prevAlertsEnabled: true,
      nextAlertsEnabled: false,
      existingStartedAt: t0,
      now: t1,
    }),
    null
  );
  assert.strictEqual(
    resolveDriverWhatsappMonitoringStartedAt({
      prevNotificationsEnabled: true,
      nextNotificationsEnabled: false,
      existingStartedAt: t0,
      now: t1,
    }),
    null
  );
  console.log('OK disable clears timestamp');
}

function testMissingTimestampWhileEnabledAnchorsNow() {
  const stuck = resolveStuckOrderMonitoringStartedAt({
    prevAlertsEnabled: true,
    nextAlertsEnabled: true,
    existingStartedAt: null,
    now: t1,
  });
  assert.strictEqual(stuck?.toISOString(), t1.toISOString());
  console.log('OK enabled with null existing anchors to now (no historical flood)');
}

testEnableTransitionResets();
testPreservesDuringUnrelatedUpdate();
testDisableClears();
testMissingTimestampWhileEnabledAnchorsNow();
console.log('All super-admin WhatsApp monitoring timestamp tests passed.');