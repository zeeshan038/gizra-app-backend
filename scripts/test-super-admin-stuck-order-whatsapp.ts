/**
 * Phase 3 — Super Admin stuck-order WhatsApp (pure logic, no DB/Twilio).
 */
import assert from 'assert';
import {
  buildSuperAdminStuckOrderVariables,
  superAdminStuckOrderIdempotencyKey,
} from '../src/utils/whatsapp/superAdminStuckOrderWhatsapp';
import {
  effectiveStuckDurationMs,
  isOrderExcludedFromStuckWhatsapp,
  isRestaurantConfirmPendingStuck,
  localizedStuckOrderDelayReason,
  parseStuckOrderDelayTypeFromIdempotencyKey,
  resolveDriverAssignmentEligibilityAnchor,
  resolveRestaurantConfirmPendingAnchor,
} from '../src/utils/whatsapp/stuckOrderWhatsappEligibility';
import type { orders } from '@prisma/client';

function baseOrder(overrides: Partial<orders>): orders {
  const now = new Date('2026-01-01T12:00:00Z');
  return {
    id: 1n,
    order_status: 'pending',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    scheduled: false,
    schedule_at: null,
    created_at: now,
    pending: now,
    confirmed: null,
    accepted: null,
    processing: null,
    handover: null,
    delivery_man_id: null,
    is_manual_dispatch: false,
    subscription_id: null,
    restaurant_id: 1 as unknown as orders['restaurant_id'],
    restaurant_order_ref: null,
    order_amount: 0 as unknown as orders['order_amount'],
    cancellation_reason: null,
    cancellation_note: null,
    canceled_by: null,
    ...overrides,
  } as orders;
}

function testExclusions() {
  assert.strictEqual(
    isOrderExcludedFromStuckWhatsapp({
      order_status: 'canceled',
      order_type: 'delivery',
      payment_method: 'digital_payment',
      payment_status: 'unpaid',
    }),
    true
  );
  assert.strictEqual(
    isOrderExcludedFromStuckWhatsapp({
      order_status: 'pending_payment',
      order_type: 'delivery',
      payment_method: 'digital_payment',
      payment_status: 'unpaid',
    }),
    true
  );
  assert.strictEqual(
    isOrderExcludedFromStuckWhatsapp({
      order_status: 'pending',
      order_type: 'pos',
      payment_method: 'cash_on_delivery',
      payment_status: 'unpaid',
    }),
    true
  );
  console.log('OK stuck-order exclusions');
}

function testFloodPreventionFloor() {
  const anchor = Date.parse('2026-01-01T10:00:00Z');
  const monitoring = new Date('2026-01-01T11:30:00Z');
  const now = Date.parse('2026-01-01T11:40:00Z');
  const ms = effectiveStuckDurationMs(now, anchor, monitoring);
  assert.strictEqual(ms, 10 * 60_000);
  console.log('OK monitoring floor prevents historical flood');
}

function testRestaurantConfirmStuck() {
  const created = new Date('2026-01-01T12:00:00Z');
  const order = baseOrder({ created_at: created, pending: created });
  const monitoring = new Date('2026-01-01T11:00:00Z');
  const now = new Date('2026-01-01T12:06:00Z');
  assert.strictEqual(
    isRestaurantConfirmPendingStuck({
      order,
      thresholdMinutes: 5,
      monitoringStartedAt: monitoring,
      now,
    }),
    true
  );
  assert.strictEqual(
    isRestaurantConfirmPendingStuck({
      order,
      thresholdMinutes: 5,
      monitoringStartedAt: monitoring,
      now: new Date('2026-01-01T12:03:00Z'),
    }),
    false
  );
  console.log('OK restaurant confirm pending threshold');
}

function testDriverAnchor() {
  const confirmed = new Date('2026-01-01T12:00:00Z');
  const order = baseOrder({
    order_status: 'confirmed',
    confirmed,
    pending: confirmed,
  });
  const anchor = resolveDriverAssignmentEligibilityAnchor(order, 'restaurant');
  assert.strictEqual(anchor, confirmed.getTime());
  console.log('OK driver assignment eligibility anchor');
}

function testTemplateVarsAndIdempotency() {
  const vars = buildSuperAdminStuckOrderVariables({
    orderNumber: 'A-1',
    restaurantName: 'Pizza',
    delayType: 'driver_unassigned',
    locale: 'he',
  });
  assert.strictEqual(vars['1'], 'A-1');
  assert.strictEqual(vars['2'], 'Pizza');
  assert.ok(vars['3'].length > 0);
  assert.strictEqual(
    localizedStuckOrderDelayReason('restaurant_confirm_pending', 'en'),
    'Restaurant confirmation still pending'
  );
  const key = superAdminStuckOrderIdempotencyKey('driver_unassigned', '99', '+972501234567');
  assert.strictEqual(parseStuckOrderDelayTypeFromIdempotencyKey(key), 'driver_unassigned');
  const key2 = superAdminStuckOrderIdempotencyKey('restaurant_confirm_pending', '99', '+972501234567');
  assert.notStrictEqual(key, key2);
  console.log('OK template vars and dedup keys');
}

function testRestaurantAnchor() {
  const t = Date.parse('2026-01-01T09:00:00Z');
  assert.strictEqual(
    resolveRestaurantConfirmPendingAnchor({
      pending: new Date(t),
      created_at: new Date(t + 1000),
    }),
    t
  );
  console.log('OK restaurant confirm anchor prefers pending timestamp');
}

testExclusions();
testFloodPreventionFloor();
testRestaurantConfirmStuck();
testDriverAnchor();
testTemplateVarsAndIdempotency();
testRestaurantAnchor();
console.log('All super-admin stuck-order WhatsApp tests passed.');