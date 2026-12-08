/**
 * Regression tests for fulfillment FCM / WhatsApp dispatch outcome (no DB).
 */
import assert from 'assert';
import {
  areFulfillmentChannelsComplete,
  summarizeFulfillmentChannelErrors,
} from '../src/utils/payment/fulfillmentChannelDispatch';
import {
  applyLegacyCustomerLegToChannels,
  isOutboxDispatchClosed,
  resolveLegacyOutboxCustomerLeg,
} from '../src/utils/payment/legacyOutboxCustomerLeg';
import {
  buildVendorNewOrderFcmDiagnostics,
  interpretVendorNewOrderFcmAttempts,
} from '../src/utils/notifications/sendOrderNotification';
import { interpretRestaurantNewOrderWhatsappEnqueue } from '../src/utils/whatsapp/restaurantNotify';

function testWhatsappIntentionalSkip() {
  const out = interpretRestaurantNewOrderWhatsappEnqueue({
    id: '0',
    status: 'skipped',
    skipped: 'restaurant_new_order_disabled',
  });
  assert.strictEqual(out.stampChannel, true);
  assert.strictEqual(out.reason, 'restaurant_new_order_disabled');
  console.log('OK whatsapp intentional skip');
}

function testWhatsappConfigErrors() {
  for (const reason of ['content_sid_missing', 'twilio_credentials_missing', 'invalid_phone']) {
    const out = interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: reason,
    });
    assert.strictEqual(out.stampChannel, false, reason);
    assert.strictEqual(out.reason, reason);
  }
  console.log('OK whatsapp config / data errors not stamped');
}

function testWhatsappDurableHandoff() {
  for (const status of ['queued', 'sent', 'failed'] as const) {
    const out = interpretRestaurantNewOrderWhatsappEnqueue({ id: '42', status });
    assert.strictEqual(out.stampChannel, true, status);
    assert.ok(out.reason?.startsWith('handed_off:'));
  }
  console.log('OK whatsapp durable queue handoff');
}

function testWhatsappEnqueueFailure() {
  const out = interpretRestaurantNewOrderWhatsappEnqueue({ id: '0', status: 'queued' });
  assert.strictEqual(out.stampChannel, false);
  console.log('OK whatsapp enqueue failure without row');
}

function testFcmVendorToggleSkip() {
  const out = interpretVendorNewOrderFcmAttempts({
    pushAllowed: false,
    topicAttempt: null,
    deviceAttempts: [],
    hadDeviceTokens: false,
  });
  assert.strictEqual(out.stampChannel, true);
  assert.strictEqual(out.reason, 'vendor_push_disabled');
  console.log('OK fcm vendor toggle intentional skip');
}

function testFcmTopicOrDeviceSuccess() {
  const topicOnly = interpretVendorNewOrderFcmAttempts({
    pushAllowed: true,
    topicAttempt: { accepted: true },
    deviceAttempts: [{ accepted: false, reason: 'fcm_rejected' }],
    hadDeviceTokens: true,
  });
  assert.strictEqual(topicOnly.stampChannel, true);

  const deviceOnly = interpretVendorNewOrderFcmAttempts({
    pushAllowed: true,
    topicAttempt: { accepted: false, reason: 'fcm_rejected' },
    deviceAttempts: [{ accepted: true }],
    hadDeviceTokens: true,
  });
  assert.strictEqual(deviceOnly.stampChannel, true);
  console.log('OK fcm success on topic or device');
}

function testFcmAllRejected() {
  const out = interpretVendorNewOrderFcmAttempts({
    pushAllowed: true,
    topicAttempt: { accepted: false, reason: 'fcm_rejected' },
    deviceAttempts: [
      { accepted: false, reason: 'fcm_rejected' },
      { accepted: false, reason: 'fcm_rejected' },
    ],
    hadDeviceTokens: true,
  });
  assert.strictEqual(out.stampChannel, false);
  assert.strictEqual(out.reason, 'fcm_all_targets_rejected');
  console.log('OK fcm all targets rejected');
}

function testFcmNotConfigured() {
  const out = interpretVendorNewOrderFcmAttempts({
    pushAllowed: true,
    topicAttempt: { accepted: false, reason: 'fcm_not_configured' },
    deviceAttempts: [],
    hadDeviceTokens: false,
  });
  assert.strictEqual(out.stampChannel, false);
  assert.strictEqual(out.reason, 'fcm_not_configured');
  console.log('OK fcm not configured');
}

function testPartialChannelCompletion() {
  const partial = {
    notify_socket_at: new Date(),
    notify_fcm_at: new Date(),
    notify_customer_order_at: new Date(),
    notify_whatsapp_at: null,
    notify_whatsapp_restaurant_at: null,
    notify_whatsapp_admin_at: null,
    pos_enqueued_at: new Date(),
  };
  assert.strictEqual(areFulfillmentChannelsComplete(partial), false);

  const full = {
    ...partial,
    notify_whatsapp_restaurant_at: new Date(),
    notify_whatsapp_admin_at: new Date(),
    notify_whatsapp_at: new Date(),
  };
  assert.strictEqual(areFulfillmentChannelsComplete(full), true);
  console.log('OK partial vs full channel completion');
}

function testErrorSummary() {
  const summary = summarizeFulfillmentChannelErrors([
    { channel: 'fcm', error: 'fcm_not_configured' },
    { channel: 'whatsapp', error: 'content_sid_missing' },
  ]);
  assert.strictEqual(summary, 'fcm:fcm_not_configured; whatsapp:content_sid_missing');
  console.log('OK channel error summary for outbox last_error');
}

function testFcmDiagnosticsTopicVsDevice() {
  const topicOnly = buildVendorNewOrderFcmDiagnostics({
    pushAllowed: true,
    topicAttempt: { accepted: true },
    deviceAttempts: [{ accepted: false, reason: 'fcm_rejected' }],
  });
  assert.strictEqual(topicOnly.deliveryVia, 'firebase_topic');
  assert.strictEqual(topicOnly.topicAccepted, true);
  assert.strictEqual(topicOnly.deviceAcceptedCount, 0);

  const deviceOnly = buildVendorNewOrderFcmDiagnostics({
    pushAllowed: true,
    topicAttempt: { accepted: false, reason: 'fcm_rejected' },
    deviceAttempts: [{ accepted: true }, { accepted: false, reason: 'fcm_rejected' }],
  });
  assert.strictEqual(deviceOnly.deliveryVia, 'firebase_device');
  assert.strictEqual(deviceOnly.deviceAcceptedCount, 1);
  assert.strictEqual(deviceOnly.deviceAttemptedCount, 2);
  console.log('OK fcm diagnostics distinguish topic vs device acceptance');
}

function testLegacyCompletedOutboxBackfill() {
  const fcmAt = new Date('2025-01-01T12:00:00Z');
  const resolved = resolveLegacyOutboxCustomerLeg({
    status: 'completed',
    completed_at: new Date('2025-01-01T12:05:00Z'),
    notify_fcm_at: fcmAt,
    notify_customer_order_at: null,
  });
  assert.strictEqual(resolved.shouldBackfillCustomerLeg, true);
  assert.strictEqual(resolved.notify_customer_order_at, fcmAt);
  assert.strictEqual(isOutboxDispatchClosed({ status: 'completed', completed_at: new Date() }), true);
  console.log('OK legacy completed row backfills customer leg from notify_fcm_at');
}

function testLegacyPendingNeverDispatchedNoBackfill() {
  const resolved = resolveLegacyOutboxCustomerLeg({
    status: 'pending',
    completed_at: null,
    notify_fcm_at: null,
    notify_customer_order_at: null,
  });
  assert.strictEqual(resolved.shouldBackfillCustomerLeg, false);
  assert.strictEqual(resolved.notify_customer_order_at, null);
  const channels = applyLegacyCustomerLegToChannels(
    {
      notify_socket_at: new Date(),
      notify_fcm_at: null,
      notify_customer_order_at: null,
      notify_whatsapp_at: null,
      notify_whatsapp_restaurant_at: null,
      notify_whatsapp_admin_at: null,
      pos_enqueued_at: null,
    },
    resolved
  );
  assert.strictEqual(channels.notify_customer_order_at, null);
  console.log('OK pending row without notify_fcm_at keeps customer leg undispatched');
}

function testLegacyPendingFcmStampBackfill() {
  const fcmAt = new Date('2025-06-01T10:00:00Z');
  const resolved = resolveLegacyOutboxCustomerLeg({
    status: 'pending',
    completed_at: null,
    notify_fcm_at: fcmAt,
    notify_customer_order_at: null,
  });
  assert.strictEqual(resolved.shouldBackfillCustomerLeg, true);
  const channels = applyLegacyCustomerLegToChannels(
    {
      notify_socket_at: null,
      notify_fcm_at: fcmAt,
      notify_customer_order_at: null,
      notify_whatsapp_at: null,
      notify_whatsapp_restaurant_at: null,
      notify_whatsapp_admin_at: null,
      pos_enqueued_at: null,
    },
    resolved
  );
  assert.strictEqual(channels.notify_customer_order_at, fcmAt);
  console.log('OK pending row with notify_fcm_at inherits customer leg timestamp');
}

function testLegacyDoesNotUseCompletedWithoutFcmEvidence() {
  const resolved = resolveLegacyOutboxCustomerLeg({
    status: 'completed',
    completed_at: new Date(),
    notify_fcm_at: null,
    notify_customer_order_at: null,
  });
  assert.strictEqual(resolved.shouldBackfillCustomerLeg, false);
  console.log('OK completed without notify_fcm_at does not infer customer leg');
}

function testCustomerLegIndependentOfFcmStamp() {
  const retryState = {
    notify_socket_at: new Date(),
    notify_customer_order_at: new Date(),
    notify_fcm_at: null,
    notify_whatsapp_at: new Date(),
    notify_whatsapp_restaurant_at: new Date(),
    notify_whatsapp_admin_at: new Date(),
    pos_enqueued_at: new Date(),
  };
  assert.strictEqual(areFulfillmentChannelsComplete(retryState), false);
  assert.ok(retryState.notify_customer_order_at);
  console.log('OK customer leg can complete while vendor FCM still pending');
}

function main() {
  testWhatsappIntentionalSkip();
  testWhatsappConfigErrors();
  testWhatsappDurableHandoff();
  testWhatsappEnqueueFailure();
  testFcmVendorToggleSkip();
  testFcmTopicOrDeviceSuccess();
  testFcmAllRejected();
  testFcmNotConfigured();
  testPartialChannelCompletion();
  testErrorSummary();
  testFcmDiagnosticsTopicVsDevice();
  testCustomerLegIndependentOfFcmStamp();
  testLegacyCompletedOutboxBackfill();
  testLegacyPendingNeverDispatchedNoBackfill();
  testLegacyPendingFcmStampBackfill();
  testLegacyDoesNotUseCompletedWithoutFcmEvidence();
  console.log('All fulfillment channel dispatch tests passed.');
}

main();