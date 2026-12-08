/**
 * Regression tests for POS vendor test-push FCM diagnostics (no network).
 */
import assert from 'assert';
import { maskFcmToken, isFcmCredentialsConfigured } from '../src/utils/notifications/fcm';
import { formatVendorTestPushLegacyDelivery } from '../src/utils/notifications/vendorTestPushFcm';

function testMaskFcmToken() {
  assert.strictEqual(maskFcmToken(null), null);
  assert.strictEqual(maskFcmToken(''), null);
  assert.strictEqual(maskFcmToken('short'), '***');
  const masked = maskFcmToken('abcdefghijklmnopqrstuvwxyz0123456789');
  assert.ok(masked!.includes('…'));
  assert.ok(masked!.includes('chars'));
  assert.ok(!masked!.includes('abcdefghijklmnopqrstuvwxyz0123456789'));
  console.log('OK maskFcmToken redacts');
}

function testLegacyDeliveryFirebaseAccepted() {
  const legacy = formatVendorTestPushLegacyDelivery({
    pushAllowed: true,
    topic: 'restaurant_panel_9_message',
    topicResult: { topic: 'restaurant_panel_9_message', accepted: true },
    devices: [],
  });
  assert.strictEqual(legacy.device, 'no_token — call PUT /api/vendor/fcm-token');
  assert.strictEqual(legacy.topic, 'sent:restaurant_panel_9_message');
  console.log('OK legacy topic sent without device token');
}

function testLegacyDeliveryRejected() {
  const legacy = formatVendorTestPushLegacyDelivery({
    pushAllowed: true,
    topic: 'restaurant_panel_9_message',
    topicResult: {
      topic: 'restaurant_panel_9_message',
      accepted: false,
      reason: 'fcm_not_configured',
    },
    devices: [
      {
        slot: 'mobile',
        token_masked: 'abcd…wxyz (140 chars)',
        accepted: false,
        reason: 'fcm_not_configured',
      },
    ],
  });
  assert.strictEqual(legacy.device, 'firebase_rejected:fcm_not_configured');
  assert.strictEqual(legacy.topic, 'firebase_rejected:fcm_not_configured');
  console.log('OK legacy strings on rejection');
}

function testLegacyDeliverySentOnlyWhenAccepted() {
  const ok = formatVendorTestPushLegacyDelivery({
    pushAllowed: true,
    topic: 'restaurant_panel_1_message',
    topicResult: { topic: 'restaurant_panel_1_message', accepted: false, reason: 'fcm_rejected' },
    devices: [
      {
        slot: 'mobile',
        token_masked: 'x',
        accepted: true,
      },
    ],
  });
  assert.strictEqual(ok.device, 'sent');
  assert.ok(ok.topic.startsWith('firebase_rejected:'));
  console.log('OK legacy device sent only on firebase acceptance');
}

function testFcmConfiguredHelper() {
  assert.strictEqual(typeof isFcmCredentialsConfigured(), 'boolean');
  console.log('OK isFcmCredentialsConfigured');
}

function testNotificationTestPushUsesTrySend() {
  const fs = require('fs') as typeof import('fs');
  const src = fs.readFileSync(
    `${__dirname}/../src/utils/notifications/vendorTestPushFcm.ts`,
    'utf8'
  );
  assert.ok(src.includes('trySendFcmToDevice'));
  assert.ok(src.includes('trySendFcmToTopic'));
  const controller = fs.readFileSync(
    `${__dirname}/../src/controllers/vendor/notificationTestPush.ts`,
    'utf8'
  );
  assert.ok(controller.includes('runVendorTestPushFcm'));
  assert.ok(!controller.includes('sendFcmToDevice'));
  console.log('OK test-push uses trySend helpers');
}

function main() {
  testMaskFcmToken();
  testLegacyDeliveryFirebaseAccepted();
  testLegacyDeliveryRejected();
  testLegacyDeliverySentOnlyWhenAccepted();
  testFcmConfiguredHelper();
  testNotificationTestPushUsesTrySend();
  console.log('All vendor test-push FCM tests passed.');
}

main();