/**
 * Send-time revalidation for incoming-order + cancellation WhatsApp rows.
 */
import assert from 'assert';
import {
  isCancellationWhatsappMessageType,
  isIncomingOrderWhatsappMessageType,
  revalidateCancellationWhatsappOrder,
  revalidateIncomingOrderWhatsappOrder,
  requiresOrderLifecycleRevalidation,
} from '../src/utils/whatsapp/orderLifecycleWhatsappRevalidation';

function testRequiresRevalidationTypes() {
  assert.strictEqual(isIncomingOrderWhatsappMessageType('restaurant_new_order_v3'), true);
  assert.strictEqual(isIncomingOrderWhatsappMessageType('restaurant_new_order'), true);
  assert.strictEqual(isIncomingOrderWhatsappMessageType('super_admin_new_order'), true);
  assert.strictEqual(isCancellationWhatsappMessageType('restaurant_order_cancelled'), true);
  assert.strictEqual(isCancellationWhatsappMessageType('super_admin_order_cancelled'), true);
  assert.strictEqual(requiresOrderLifecycleRevalidation('driver_order_request'), false);
  console.log('OK lifecycle message type coverage');
}

function testIncomingOrderSuppressedAfterCancel() {
  const open = revalidateIncomingOrderWhatsappOrder({
    order_status: 'pending',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
  });
  assert.strictEqual(open.ok, true);

  const canceled = revalidateIncomingOrderWhatsappOrder({
    order_status: 'canceled',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
  });
  assert.strictEqual(canceled.ok, false);
  if (!canceled.ok) {
    assert.strictEqual(canceled.reason, 'order_not_open_for_incoming_whatsapp');
  }

  const failed = revalidateIncomingOrderWhatsappOrder({
    order_status: 'failed',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
  });
  assert.strictEqual(failed.ok, false);
  console.log('OK stale incoming-order blocked after cancel/fail');
}

function testIncomingUnpaidDigitalAndDelivered() {
  const hyp = revalidateIncomingOrderWhatsappOrder({
    order_status: 'pending',
    order_type: 'delivery',
    payment_method: 'digital_payment',
    payment_status: 'unpaid',
  });
  assert.strictEqual(hyp.ok, false);

  const delivered = revalidateIncomingOrderWhatsappOrder({
    order_status: 'delivered',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'paid',
  });
  assert.strictEqual(delivered.ok, false);
  if (!delivered.ok) {
    assert.strictEqual(delivered.reason, 'order_terminal_for_incoming_whatsapp');
  }

  const refunded = revalidateIncomingOrderWhatsappOrder({
    order_status: 'refunded',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'paid',
  });
  assert.strictEqual(refunded.ok, false);
  if (!refunded.ok) {
    assert.strictEqual(refunded.reason, 'order_terminal_for_incoming_whatsapp');
  }
  console.log('OK unpaid HYP + terminal statuses for incoming');
}

function testCancellationCommittedState() {
  const validRestaurant = revalidateCancellationWhatsappOrder('restaurant_order_cancelled', {
    order_status: 'canceled',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
  });
  assert.strictEqual(validRestaurant.ok, true);

  const validAdmin = revalidateCancellationWhatsappOrder('super_admin_order_cancelled', {
    order_status: 'canceled',
    payment_method: 'digital_payment',
    payment_status: 'unpaid',
  });
  assert.strictEqual(validAdmin.ok, true);

  const notCanceled = revalidateCancellationWhatsappOrder('super_admin_order_cancelled', {
    order_status: 'pending',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
  });
  assert.strictEqual(notCanceled.ok, false);
  if (!notCanceled.ok) assert.strictEqual(notCanceled.reason, 'order_not_canceled');

  const hypRestaurant = revalidateCancellationWhatsappOrder('restaurant_order_cancelled', {
    order_status: 'canceled',
    payment_method: 'digital_payment',
    payment_status: 'unpaid',
  });
  assert.strictEqual(hypRestaurant.ok, false);
  if (!hypRestaurant.ok) {
    assert.strictEqual(hypRestaurant.reason, 'restaurant_cancel_ineligible_order');
  }
  console.log('OK cancellation revalidation + valid admin cancel on unpaid HYP');
}

function testFailedSendThenCancelScenario() {
  // Simulates: row queued while pending, Twilio failed, order canceled before worker retry.
  const stillPending = revalidateIncomingOrderWhatsappOrder({
    order_status: 'pending',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
  });
  assert.strictEqual(stillPending.ok, true);

  const afterCancelRetry = revalidateIncomingOrderWhatsappOrder({
    order_status: 'canceled',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
  });
  assert.strictEqual(afterCancelRetry.ok, false);
  console.log('OK failed incoming-order then cancel blocks retry');
}

testRequiresRevalidationTypes();
testIncomingOrderSuppressedAfterCancel();
testIncomingUnpaidDigitalAndDelivered();
testCancellationCommittedState();
testFailedSendThenCancelScenario();
console.log('All WhatsApp order-lifecycle revalidation tests passed.');