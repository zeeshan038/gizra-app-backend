/**
 * POS vendor FCM: event_id, data-only flag, unregistered token rules.
 */
import assert from 'assert';
import {
  isLegacyFcmNotRegisteredError,
  isPermanentFcmUnregisteredError,
} from '../src/utils/notifications/fcm';
import {
  fcmSendOptionsForPosVendorNewOrder,
  isPosNewOrderFcmDataOnlyEnabled,
  posVendorIncomingOrderEventId,
} from '../src/utils/notifications/posVendorFcm';

function testEventIdStable() {
  const a = posVendorIncomingOrderEventId({
    restaurant_id: 9,
    order_id: '1001',
    fcm_type: 'new_order',
  });
  const b = posVendorIncomingOrderEventId({
    restaurant_id: 9,
    order_id: '1001',
    fcm_type: 'new_order',
  });
  assert.strictEqual(a, b);
  assert.strictEqual(a, 'pos:9:new_order:1001');
  const rem = posVendorIncomingOrderEventId({
    restaurant_id: 9,
    order_id: '1001',
    fcm_type: 'scheduled_order',
    reminder: true,
  });
  assert.strictEqual(rem, 'pos:9:scheduled_reminder:1001');
  console.log('OK pos event_id');
}

function testDataOnlyDefaultOff() {
  const prev = process.env.POS_FCM_NEW_ORDER_DATA_ONLY;
  delete process.env.POS_FCM_NEW_ORDER_DATA_ONLY;
  assert.strictEqual(isPosNewOrderFcmDataOnlyEnabled(), false);
  assert.strictEqual(fcmSendOptionsForPosVendorNewOrder('new_order'), undefined);
  assert.strictEqual(fcmSendOptionsForPosVendorNewOrder('order_status'), undefined);
  if (prev !== undefined) process.env.POS_FCM_NEW_ORDER_DATA_ONLY = prev;
  console.log('OK data-only off by default');
}

function testDataOnlyWhenEnabled() {
  const prev = process.env.POS_FCM_NEW_ORDER_DATA_ONLY;
  process.env.POS_FCM_NEW_ORDER_DATA_ONLY = '1';
  assert.strictEqual(isPosNewOrderFcmDataOnlyEnabled(), true);
  assert.deepStrictEqual(fcmSendOptionsForPosVendorNewOrder('new_order'), { dataOnly: true });
  assert.deepStrictEqual(fcmSendOptionsForPosVendorNewOrder('scheduled_order'), {
    dataOnly: true,
  });
  if (prev === undefined) delete process.env.POS_FCM_NEW_ORDER_DATA_ONLY;
  else process.env.POS_FCM_NEW_ORDER_DATA_ONLY = prev;
  console.log('OK data-only env gate');
}

function testUnregisteredErrorsOnly() {
  assert.strictEqual(
    isPermanentFcmUnregisteredError('messaging/registration-token-not-registered'),
    true
  );
  assert.strictEqual(isPermanentFcmUnregisteredError('messaging/invalid-registration-token'), true);
  assert.strictEqual(isPermanentFcmUnregisteredError('messaging/invalid-argument'), false);
  assert.strictEqual(isPermanentFcmUnregisteredError('messaging/unavailable'), false);
  assert.strictEqual(isLegacyFcmNotRegisteredError('NotRegistered'), true);
  assert.strictEqual(isLegacyFcmNotRegisteredError('MismatchSenderId'), false);
  console.log('OK unregistered error classification');
}

function testFcmIncludesEventIdInDataBuilder() {
  const fs = require('fs') as typeof import('fs');
  const src = fs.readFileSync(`${__dirname}/../src/utils/notifications/fcm.ts`, 'utf8');
  assert.ok(src.includes('event_id: data.event_id'));
  console.log('OK event_id in FCM data map');
}

function main() {
  testEventIdStable();
  testDataOnlyDefaultOff();
  testDataOnlyWhenEnabled();
  testUnregisteredErrorsOnly();
  testFcmIncludesEventIdInDataBuilder();
  console.log('All POS vendor FCM tests passed.');
}

main();