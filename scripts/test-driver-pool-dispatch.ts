/**
 * Driver pool dispatch — ASAP vs pre-order, COD, digital, cancellation gates (pure logic).
 */
import assert from 'assert';
import type { orders } from '@prisma/client';
import {
  DRIVER_SCHEDULE_POOL_WINDOW_MINUTES,
  passesDriverPoolSchedulePolicy,
  passesNotDigitalPending,
} from '../src/utils/deliveryman/orderHelpers';
import {
  evaluateDriverPoolDispatchSync,
  shouldDeduplicateDriverPoolBroadcast,
} from '../src/utils/deliveryman/driverPoolDispatch';
import { isMarketplaceDeliveryPreorder } from '../src/utils/order/marketplacePreorder';
import { buildDriverOrderRequestFcm } from '../src/utils/notifications/sendOrderNotification';

function baseOrder(overrides: Partial<orders>): orders {
  const now = new Date('2026-06-15T12:00:00.000Z');
  return {
    id: BigInt(1001),
    order_status: 'confirmed',
    order_type: 'delivery',
    scheduled: false,
    schedule_at: now,
    created_at: now,
    delivery_man_id: null,
    zone_id: { toString: () => '1' } as orders['zone_id'],
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    is_manual_dispatch: false,
    driver_broadcast_sent_at: null,
    restaurant_id: { toString: () => '1' } as orders['restaurant_id'],
    order_amount: { toString: () => '50' } as orders['order_amount'],
    vehicle_id: null,
    ...overrides,
  } as orders;
}

function testAsapOmitsScheduleAtSemantics() {
  const placed = new Date('2026-06-15T12:00:00.000Z');
  assert.strictEqual(
    isMarketplaceDeliveryPreorder({
      scheduled: true,
      schedule_at: placed,
      created_at: placed,
    }),
    false,
    'same-moment schedule_at is not a pre-order'
  );
  assert.strictEqual(
    isMarketplaceDeliveryPreorder({
      scheduled: true,
      schedule_at: new Date(placed.getTime() + 30_000),
      created_at: placed,
    }),
    false,
    'within 60s lead is ASAP disguised'
  );
  assert.strictEqual(
    isMarketplaceDeliveryPreorder({
      scheduled: true,
      schedule_at: new Date(placed.getTime() + 120_000),
      created_at: placed,
    }),
    true,
    '2min+ lead is genuine pre-order'
  );
  console.log('OK asap vs preorder classification');
}

function testMislabeledAsapConfirmedDispatchesImmediately() {
  const placed = new Date('2026-06-15T12:00:00.000Z');
  const mislabeledAsap = baseOrder({
    scheduled: true,
    schedule_at: placed,
    created_at: placed,
    order_status: 'confirmed',
  });
  assert.strictEqual(isMarketplaceDeliveryPreorder(mislabeledAsap), false);
  assert.strictEqual(passesDriverPoolSchedulePolicy(mislabeledAsap), true);
  assert.strictEqual(evaluateDriverPoolDispatchSync(mislabeledAsap).ok, true);
  assert.strictEqual(buildDriverOrderRequestFcm(mislabeledAsap)?.type, 'order_request');
  console.log('OK legacy ASAP rows (scheduled flag + immediate schedule_at) pass pool policy');
}

function testGenuinePreorderOutsideWindow() {
  const placed = new Date();
  const far = new Date(placed.getTime() + 3 * 60 * 60_000);
  const order = baseOrder({
    scheduled: true,
    schedule_at: far,
    created_at: placed,
    order_status: 'confirmed',
  });
  assert.strictEqual(isMarketplaceDeliveryPreorder(order), true);
  assert.strictEqual(passesDriverPoolSchedulePolicy(order), false);
  const evaluation = evaluateDriverPoolDispatchSync(order);
  assert.strictEqual(evaluation.ok, false);
  if (!evaluation.ok) {
    assert.strictEqual(evaluation.reason, 'outside_preorder_pool_window');
  }
  console.log('OK genuine pre-order blocked outside 45m window');
}

function testPreorderInsideWindow() {
  const placed = new Date();
  const soon = new Date(placed.getTime() + 30 * 60_000);
  const order = baseOrder({
    scheduled: true,
    schedule_at: soon,
    created_at: placed,
    order_status: 'confirmed',
  });
  assert.strictEqual(passesDriverPoolSchedulePolicy(order), true);
  console.log('OK pre-order inside window passes policy');
}

function testDigitalPendingVsConfirmed() {
  const pendingDigital = baseOrder({
    order_status: 'pending',
    payment_method: 'digital_payment',
    payment_status: 'unpaid',
  });
  assert.strictEqual(passesNotDigitalPending(pendingDigital), false);
  const pendingEval = evaluateDriverPoolDispatchSync(pendingDigital);
  assert.strictEqual(pendingEval.ok, false);
  if (!pendingEval.ok) assert.strictEqual(pendingEval.reason, 'digital_pending_unpaid');

  const confirmedDigitalPaid = baseOrder({
    order_status: 'confirmed',
    payment_method: 'digital_payment',
    payment_status: 'paid',
  });
  assert.strictEqual(passesNotDigitalPending(confirmedDigitalPaid), true);
  assert.strictEqual(evaluateDriverPoolDispatchSync(confirmedDigitalPaid).ok, true);
  console.log('OK digital pending blocked; confirmed paid allowed');
}

function testCancelledAndAssigned() {
  const canceled = baseOrder({ order_status: 'canceled' });
  assert.strictEqual(evaluateDriverPoolDispatchSync(canceled).ok, true, 'sync allows; status filter is later');

  const assigned = baseOrder({ delivery_man_id: { toString: () => '9' } as orders['delivery_man_id'] });
  const assignedEval = evaluateDriverPoolDispatchSync(assigned);
  assert.strictEqual(assignedEval.ok, false);
  if (!assignedEval.ok) assert.strictEqual(assignedEval.reason, 'already_assigned');
  console.log('OK assigned blocked');
}

function testPreorderBroadcastDedup() {
  const placed = new Date('2026-06-15T12:00:00.000Z');
  const preorder = baseOrder({
    scheduled: true,
    schedule_at: new Date(placed.getTime() + 2 * 60 * 60_000),
    created_at: placed,
    driver_broadcast_sent_at: new Date(),
  });
  assert.strictEqual(shouldDeduplicateDriverPoolBroadcast(preorder), true);
  const asap = baseOrder({ scheduled: false, driver_broadcast_sent_at: new Date() });
  assert.strictEqual(shouldDeduplicateDriverPoolBroadcast(asap), false);
  console.log('OK dedup only for pre-orders with driver_broadcast_sent_at');
}

function testWindowConstant() {
  assert.strictEqual(DRIVER_SCHEDULE_POOL_WINDOW_MINUTES, 45);
  console.log('OK driver window constant');
}

function main() {
  testAsapOmitsScheduleAtSemantics();
  testMislabeledAsapConfirmedDispatchesImmediately();
  testGenuinePreorderOutsideWindow();
  testPreorderInsideWindow();
  testDigitalPendingVsConfirmed();
  testCancelledAndAssigned();
  testPreorderBroadcastDedup();
  testWindowConstant();
  console.log('All driver pool dispatch tests passed.');
}

main();