/**
 * WhatsApp Phase 2 — order cancellation templates (no DB / Twilio).
 */
import assert from 'assert';
import {
  buildRestaurantOrderCancelledVariables,
  buildSuperAdminOrderCancelledVariables,
} from '../src/utils/whatsapp/cancelledOrderWhatsapp';
import {
  isOrderOpenForIncomingOrderWhatsapp,
  isUnconfirmedDigitalMarketplaceOrder,
  resolveCancellationReasonForTemplate,
  shouldSendRestaurantOrderCancelledWhatsapp,
  validateWhatsappTemplateVariables,
} from '../src/utils/whatsapp/orderCancellationWhatsappEligibility';
import { localizedOrderTypeLabel } from '../src/utils/whatsapp/orderTypeLabels';
import { whatsappIdempotencyKey } from '../src/utils/whatsapp/incomingOrderWhatsapp';
import { interpretRestaurantNewOrderWhatsappEnqueue } from '../src/utils/whatsapp/restaurantNotify';

function testRestaurantCancelVariables() {
  const vars = buildRestaurantOrderCancelledVariables({
    orderNumber: 'POS-9',
    orderAmount: 88,
    orderType: 'delivery',
    cancellationReason: 'Out of stock',
    orderId: '5001',
    locale: 'en',
  });
  assert.strictEqual(vars['1'], 'POS-9');
  assert.strictEqual(vars['2'], '88.00');
  assert.strictEqual(vars['4'], 'Out of stock');
  assert.strictEqual(vars['5'], '5001');
  assert.strictEqual(vars['3'], localizedOrderTypeLabel('delivery', 'en'));
  assert.ok(validateWhatsappTemplateVariables(vars, ['1', '2', '3', '4', '5']));
  console.log('OK restaurant cancellation variables');
}

function testSuperAdminCancelVariables() {
  const vars = buildSuperAdminOrderCancelledVariables({
    orderNumber: '12',
    restaurantName: 'Shawarma',
    cancellationReason: 'Rejected via POS',
  });
  assert.strictEqual(vars['2'], 'Shawarma');
  assert.ok(validateWhatsappTemplateVariables(vars, ['1', '2', '3']));
  console.log('OK super admin cancellation variables');
}

function testHypEligibility() {
  assert.strictEqual(
    isUnconfirmedDigitalMarketplaceOrder({
      payment_method: 'digital_payment',
      payment_status: 'unpaid',
    }),
    true
  );
  assert.strictEqual(
    shouldSendRestaurantOrderCancelledWhatsapp({
      order_status: 'canceled',
      payment_method: 'digital_payment',
      payment_status: 'unpaid',
    }),
    false
  );
  assert.strictEqual(
    shouldSendRestaurantOrderCancelledWhatsapp({
      order_status: 'canceled',
      payment_method: 'cash_on_delivery',
      payment_status: 'unpaid',
    }),
    true
  );
  console.log('OK HYP / restaurant cancel eligibility');
}

function testIncomingOrderClosedStatuses() {
  assert.strictEqual(isOrderOpenForIncomingOrderWhatsapp('pending'), true);
  assert.strictEqual(isOrderOpenForIncomingOrderWhatsapp('canceled'), false);
  assert.strictEqual(isOrderOpenForIncomingOrderWhatsapp('pending_payment'), false);
  const skip = interpretRestaurantNewOrderWhatsappEnqueue({
    id: '0',
    status: 'skipped',
    skipped: 'order_not_open_for_incoming_whatsapp',
  });
  assert.strictEqual(skip.stampChannel, true);
  console.log('OK stale incoming-order guard');
}

function testCancellationReasonFallback() {
  const he = resolveCancellationReasonForTemplate(
    { cancellation_reason: null, canceled_by: 'restaurant' },
    'he'
  );
  assert.ok(he.length > 0);
  const custom = resolveCancellationReasonForTemplate(
    { cancellation_reason: '  Busy kitchen ', canceled_by: null },
    'en'
  );
  assert.strictEqual(custom, 'Busy kitchen');
  console.log('OK cancellation reason text');
}

function testIdempotencyKeys() {
  const a = whatsappIdempotencyKey('restaurant_order_cancelled', '1', '+972501111111');
  const b = whatsappIdempotencyKey('super_admin_order_cancelled', '1', '+972501111111');
  assert.notStrictEqual(a, b);
  console.log('OK cancellation idempotency keys per type');
}

function testIntentionalSkipsStamp() {
  for (const skipped of [
    'restaurant_order_cancelled_disabled',
    'super_admin_order_cancelled_disabled',
    'restaurant_cancel_ineligible_order',
  ] as const) {
    const out = interpretRestaurantNewOrderWhatsappEnqueue({ id: '0', status: 'skipped', skipped });
    assert.strictEqual(out.stampChannel, true, skipped);
  }
  console.log('OK cancellation feature-off / ineligible skips');
}

testRestaurantCancelVariables();
testSuperAdminCancelVariables();
testHypEligibility();
testIncomingOrderClosedStatuses();
testCancellationReasonFallback();
testIdempotencyKeys();
testIntentionalSkipsStamp();
console.log('All order-cancellation WhatsApp regression tests passed.');