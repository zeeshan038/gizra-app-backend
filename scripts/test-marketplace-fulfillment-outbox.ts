/**
 * Regression tests for COD / wallet durable fulfillment outbox (no HYP network).
 */
import assert from 'assert';
import {
  isActiveFulfillmentDispatchOrderStatus,
  isOrderEligibleForFulfillmentDispatchSync,
  isSyntheticMarketplaceFulfillmentPaymentRequestId,
  marketplaceFulfillmentPaymentRequestId,
  shouldEnqueueMarketplaceFulfillmentOutbox,
} from '../src/utils/payment/marketplaceFulfillmentOutbox';
import { triggerFulfillmentOutboxDispatchSafe } from '../src/utils/payment/orderFulfillmentOutbox';

function testSyntheticPaymentRequestId() {
  const orderId = 424242n;
  const a = marketplaceFulfillmentPaymentRequestId(orderId);
  const b = marketplaceFulfillmentPaymentRequestId(orderId);
  assert.strictEqual(a, b);
  assert.ok(isSyntheticMarketplaceFulfillmentPaymentRequestId(a));
  assert.ok(!isSyntheticMarketplaceFulfillmentPaymentRequestId('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'));
  console.log('OK synthetic marketplace payment_request_id');
}

function testShouldEnqueueMarketplace() {
  const base = {
    fulfillmentHold: false,
    paymentMethod: 'cash_on_delivery' as string,
    prepaidCheckout: false,
    orderStatus: 'confirmed',
  };
  assert.strictEqual(shouldEnqueueMarketplaceFulfillmentOutbox(base), true);
  assert.strictEqual(
    shouldEnqueueMarketplaceFulfillmentOutbox({ ...base, paymentMethod: 'wallet' }),
    true
  );
  assert.strictEqual(
    shouldEnqueueMarketplaceFulfillmentOutbox({ ...base, orderStatus: 'pending_payment' }),
    false
  );
  assert.strictEqual(
    shouldEnqueueMarketplaceFulfillmentOutbox({ ...base, fulfillmentHold: true }),
    false
  );
  assert.strictEqual(
    shouldEnqueueMarketplaceFulfillmentOutbox({ ...base, prepaidCheckout: true }),
    false
  );
  assert.strictEqual(
    shouldEnqueueMarketplaceFulfillmentOutbox({ ...base, paymentMethod: 'digital_payment' }),
    false
  );
  console.log('OK shouldEnqueue marketplace outbox gates');
}

function testDispatchEligibilityCodVsHyp() {
  const codUnpaid = {
    order_status: 'confirmed',
    payment_status: 'unpaid',
    payment_method: 'cash_on_delivery',
  };
  assert.strictEqual(
    isOrderEligibleForFulfillmentDispatchSync(codUnpaid, false),
    true,
    'COD without paid'
  );
  assert.strictEqual(
    isOrderEligibleForFulfillmentDispatchSync(codUnpaid, true),
    false,
    'HYP unpaid blocked'
  );
  assert.strictEqual(
    isOrderEligibleForFulfillmentDispatchSync(
      { order_status: 'confirmed', payment_status: 'paid', payment_method: 'digital_payment' },
      true
    ),
    true,
    'HYP paid allowed'
  );
  assert.strictEqual(
    isOrderEligibleForFulfillmentDispatchSync(
      {
        order_status: 'pending_payment',
        payment_status: 'unpaid',
        payment_method: 'cash_on_delivery',
      },
      false
    ),
    false,
    'pending_payment blocked'
  );
  console.log('OK COD vs HYP fulfillment eligibility');
}

function testDigitalPaymentUnpaidBlockedDespiteSyntheticId() {
  const unpaidDigital = {
    order_status: 'confirmed',
    payment_status: 'unpaid',
    payment_method: 'digital_payment',
  };
  assert.strictEqual(
    isOrderEligibleForFulfillmentDispatchSync(unpaidDigital, false),
    false,
    'synthetic id must not bypass digital_payment paid requirement'
  );
  console.log('OK unpaid digital_payment blocked even with synthetic payment_request_id');
}

function testTerminalOrderStatusesBlocked() {
  for (const status of ['delivered', 'canceled', 'failed', 'refunded', 'refund_requested']) {
    assert.strictEqual(isActiveFulfillmentDispatchOrderStatus(status), false, status);
    assert.strictEqual(
      isOrderEligibleForFulfillmentDispatchSync(
        { order_status: status, payment_status: 'unpaid', payment_method: 'cash_on_delivery' },
        false
      ),
      false,
      status
    );
  }
  assert.strictEqual(isActiveFulfillmentDispatchOrderStatus('confirmed'), true);
  assert.strictEqual(isActiveFulfillmentDispatchOrderStatus('pending'), true);
  console.log('OK terminal / closed order statuses excluded from dispatch');
}

function testResendHelperUsesExistingOutboxPaymentId() {
  const fs = require('fs') as typeof import('fs');
  const src = fs.readFileSync(
    `${__dirname}/../src/utils/payment/marketplaceFulfillmentOutbox.ts`,
    'utf8'
  );
  assert.ok(
    src.includes('triggerOrderFulfillmentResendSafe'),
    'manual resend helper required'
  );
  assert.ok(
    src.includes('payment_request_id::text AS payment_request_id'),
    'must load existing outbox payment_request_id'
  );
  assert.ok(src.includes('triggerFulfillmentOutboxDispatchSafe(order.id, paymentRequestId)'));
  console.log('OK manual resend prefers existing outbox / HYP payment_request_id');
}

function testOutboxInsertIdempotentOnOrderId() {
  const fs = require('fs') as typeof import('fs');
  const src = fs.readFileSync(
    `${__dirname}/../src/utils/payment/marketplaceFulfillmentOutbox.ts`,
    'utf8'
  );
  assert.ok(src.includes('ON CONFLICT (order_id) DO NOTHING'));
  console.log('OK concurrent recovery uses order_id uniqueness');
}

function testSafeTriggerDoesNotThrowSync() {
  triggerFulfillmentOutboxDispatchSafe(
    9876543210987654321n,
    marketplaceFulfillmentPaymentRequestId(9876543210987654321n)
  );
  console.log('OK safe outbox trigger never throws synchronously');
}

function testNoDuplicateDispatchPath() {
  // Order placement must not call sendNewOrderNotification directly when outbox enqueues.
  const fs = require('fs') as typeof import('fs');
  const orderTs = fs.readFileSync(
    `${__dirname}/../src/controllers/consumer/Order.ts`,
    'utf8'
  );
  assert.ok(
    !orderTs.includes('sendNewOrderNotification'),
    'Order.ts must route via outbox only'
  );
  const extrasTs = fs.readFileSync(
    `${__dirname}/../src/controllers/consumer/OrderExtras.ts`,
    'utf8'
  );
  assert.ok(
    !extrasTs.includes('sendNewOrderNotification'),
    'OrderExtras must route via outbox only'
  );
  console.log('OK no parallel sendNewOrderNotification from place-order paths');
}

function main() {
  testSyntheticPaymentRequestId();
  testShouldEnqueueMarketplace();
  testDispatchEligibilityCodVsHyp();
  testDigitalPaymentUnpaidBlockedDespiteSyntheticId();
  testTerminalOrderStatusesBlocked();
  testResendHelperUsesExistingOutboxPaymentId();
  testOutboxInsertIdempotentOnOrderId();
  testSafeTriggerDoesNotThrowSync();
  testNoDuplicateDispatchPath();
  console.log('All marketplace fulfillment outbox tests passed.');
}

main();