/**
 * Phase 2 POS acknowledgement + poll recovery (mostly unit-level; no Twilio/FCM).
 */
import assert from 'assert';
import {
  buildPollOrderEventId,
  isOrderEligibleForPosPollUnackedRecovery,
  isOrderEligibleForVendorRecentPoll,
  isValidPosAckEventIdForOrder,
  VENDOR_RECENT_POLL_STATUSES,
  isFarFutureScheduledPreorderAt,
} from '../src/utils/vendor/order/posPollRecovery';
import { ensurePosDeliveryEligibleAt } from '../src/utils/payment/fulfillmentChannelDispatch';
import { posVendorIncomingOrderEventId } from '../src/utils/notifications/posVendorFcm';
import { pollOrdersQuerySchema, posOrderAckSchema } from '../src/schemas/vendor/Order';

function baseOrder(overrides: Record<string, unknown> = {}) {
  const created = new Date('2026-01-01T10:00:00.000Z');
  return {
    order_status: 'pending',
    payment_status: 'unpaid',
    payment_method: 'cash_on_delivery',
    order_type: 'delivery',
    scheduled: false,
    schedule_at: created,
    created_at: created,
    ...overrides,
  };
}

function testRecentPollSchemaBackwardCompat() {
  const legacy = pollOrdersQuerySchema.validate({ after_id: 42 });
  assert.strictEqual(legacy.error, undefined);
  assert.strictEqual(legacy.value.after_id, 42);
  assert.strictEqual(legacy.value.limit, 20);
  assert.strictEqual(legacy.value.include_unacked, 'false');
  console.log('OK poll schema legacy defaults');
}

function testPosAckSchema() {
  const ok = posOrderAckSchema.validate({
    event_id: 'pos:1:new_order:99',
    source: 'poll',
    terminal_id: 'ipad-1',
  });
  assert.strictEqual(ok.error, undefined);
  const bad = posOrderAckSchema.validate({ event_id: 'x', source: 'sms', terminal_id: '' });
  assert.ok(bad.error);
  console.log('OK pos-ack request schema');
}

function testCodWalletHypEligibility() {
  assert.strictEqual(
    isOrderEligibleForVendorRecentPoll(baseOrder(), { hyperPayOrderLinked: false }),
    true,
    'COD'
  );
  assert.strictEqual(
    isOrderEligibleForVendorRecentPoll(
      baseOrder({ payment_method: 'wallet', payment_status: 'paid' }),
      { hyperPayOrderLinked: false }
    ),
    true,
    'wallet'
  );
  assert.strictEqual(
    isOrderEligibleForVendorRecentPoll(
      baseOrder({
        payment_method: 'digital_payment',
        payment_status: 'paid',
      }),
      { hyperPayOrderLinked: true }
    ),
    true,
    'verified HYP'
  );
  assert.strictEqual(
    isOrderEligibleForVendorRecentPoll(
      baseOrder({
        payment_method: 'digital_payment',
        payment_status: 'unpaid',
      }),
      { hyperPayOrderLinked: true }
    ),
    false,
    'unpaid HYP'
  );
  assert.strictEqual(
    isOrderEligibleForVendorRecentPoll(
      baseOrder({ order_status: 'pending_payment' }),
      { hyperPayOrderLinked: false }
    ),
    false,
    'pending_payment'
  );
  console.log('OK COD / wallet / HYP poll payment gates');
}

function testUnackedRecoveryGates() {
  const eligibleAt = new Date();
  const outbox = { pos_delivery_eligible_at: eligibleAt, pos_acknowledged_at: null as Date | null };
  assert.strictEqual(
    isOrderEligibleForPosPollUnackedRecovery(
      baseOrder(),
      { hyperPayOrderLinked: false },
      outbox
    ),
    true
  );
  assert.strictEqual(
    isOrderEligibleForPosPollUnackedRecovery(
      baseOrder({ order_status: 'accepted' }),
      { hyperPayOrderLinked: false },
      outbox
    ),
    false,
    'accepted status'
  );
  assert.strictEqual(
    isOrderEligibleForPosPollUnackedRecovery(
      baseOrder({ order_status: 'canceled' }),
      { hyperPayOrderLinked: false },
      outbox
    ),
    false,
    'canceled'
  );
  assert.strictEqual(
    isOrderEligibleForPosPollUnackedRecovery(
      baseOrder(),
      { hyperPayOrderLinked: false },
      { pos_delivery_eligible_at: null, pos_acknowledged_at: null }
    ),
    false,
    'no eligibility timestamp'
  );
  assert.strictEqual(
    isOrderEligibleForPosPollUnackedRecovery(
      baseOrder(),
      { hyperPayOrderLinked: false },
      { pos_delivery_eligible_at: eligibleAt, pos_acknowledged_at: new Date() }
    ),
    false,
    'already acked'
  );
  console.log('OK unacked recovery gates');
}

function testScheduledPreorderWindow() {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  const created = new Date('2026-06-01T12:00:00.000Z');
  const farSlot = new Date('2026-06-01T20:00:00.000Z');
  assert.strictEqual(
    isFarFutureScheduledPreorderAt(
      { scheduled: true, schedule_at: farSlot, created_at: created },
      now,
      45
    ),
    true
  );
  const nearSlot = new Date('2026-06-01T12:30:00.000Z');
  assert.strictEqual(
    isFarFutureScheduledPreorderAt(
      { scheduled: true, schedule_at: nearSlot, created_at: created },
      now,
      45
    ),
    false
  );
  const eligibleAt = new Date();
  assert.strictEqual(
    isOrderEligibleForPosPollUnackedRecovery(
      baseOrder({
        scheduled: true,
        schedule_at: farSlot,
        created_at: created,
      }),
      { hyperPayOrderLinked: false },
      { pos_delivery_eligible_at: eligibleAt, pos_acknowledged_at: null },
      now
    ),
    false,
    'far future scheduled excluded from recovery'
  );
  console.log('OK scheduled preorder recovery window');
}

function testEventIdDedupWire() {
  const event_id = buildPollOrderEventId(5, '1001', { scheduled: false });
  assert.strictEqual(event_id, 'pos:5:new_order:1001');
  assert.strictEqual(
    isValidPosAckEventIdForOrder({
      restaurantId: 5,
      orderId: '1001',
      scheduled: false,
      event_id,
    }),
    true
  );
  const scheduledEvent = posVendorIncomingOrderEventId({
    restaurant_id: 5,
    order_id: '1001',
    fcm_type: 'scheduled_order',
    reminder: true,
  });
  assert.strictEqual(
    isValidPosAckEventIdForOrder({
      restaurantId: 5,
      orderId: '1001',
      scheduled: true,
      event_id: scheduledEvent,
    }),
    true,
    'reminder event_id'
  );
  assert.strictEqual(
    isValidPosAckEventIdForOrder({
      restaurantId: 5,
      orderId: '1001',
      scheduled: false,
      event_id: 'pos:99:new_order:1001',
    }),
    false,
    'wrong restaurant in event_id'
  );
  console.log('OK event_id validation for pos-ack');
}

function testMultiStorefrontEventIsolation() {
  const idA = buildPollOrderEventId(10, '50', { scheduled: false });
  const idB = buildPollOrderEventId(11, '50', { scheduled: false });
  assert.notStrictEqual(idA, idB);
  assert.strictEqual(
    isValidPosAckEventIdForOrder({
      restaurantId: 10,
      orderId: '50',
      scheduled: false,
      event_id: idB,
    }),
    false
  );
  console.log('OK multi-storefront event_id isolation');
}

function testRecentPollStatusesUnchanged() {
  assert.deepStrictEqual(VENDOR_RECENT_POLL_STATUSES, ['pending', 'confirmed']);
  console.log('OK legacy recent poll statuses');
}

function testUnpaidDigitalIncrementalPoll() {
  assert.strictEqual(
    isOrderEligibleForVendorRecentPoll(
      baseOrder({ payment_method: 'digital_payment', payment_status: 'unpaid' }),
      { hyperPayOrderLinked: true }
    ),
    false
  );
  assert.strictEqual(
    isOrderEligibleForVendorRecentPoll(
      baseOrder({ payment_method: 'digital_payment', payment_status: 'paid' }),
      { hyperPayOrderLinked: true }
    ),
    true
  );
  console.log('OK unpaid digital excluded from incremental poll eligibility');
}

function testEnsurePosDeliveryEligibleExported() {
  assert.strictEqual(typeof ensurePosDeliveryEligibleAt, 'function');
  console.log('OK pos_delivery_eligible_at helper exported');
}

function main() {
  testRecentPollSchemaBackwardCompat();
  testPosAckSchema();
  testCodWalletHypEligibility();
  testUnackedRecoveryGates();
  testScheduledPreorderWindow();
  testEventIdDedupWire();
  testMultiStorefrontEventIsolation();
  testRecentPollStatusesUnchanged();
  testUnpaidDigitalIncrementalPoll();
  testEnsurePosDeliveryEligibleExported();
  console.log('All POS ack/poll phase-2 tests passed.');
}

main();