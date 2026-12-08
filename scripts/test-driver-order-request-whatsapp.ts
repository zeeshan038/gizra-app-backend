/**
 * Phase 4 — Driver order-request WhatsApp (pure logic).
 */
import assert from 'assert';
import type { orders } from '@prisma/client';
import { deliveryEarningFromOrder } from '../src/utils/deliveryman/deliveryEarningAmount';
import {
  buildDriverOrderRequestWhatsappVariables,
  driverOrderRequestWhatsappIdempotencyKey,
  isOrderEligibleForDriverOrderRequestWhatsapp,
  parseDriverIdFromDriverOrderRequestKey,
} from '../src/utils/whatsapp/driverOrderRequestWhatsapp';
import { isWhatsappDriverNewOrderEnabled } from '../src/utils/whatsapp/config';
import { validateWhatsappTemplateVariables } from '../src/utils/whatsapp/orderCancellationWhatsappEligibility';
import { extractDropOffTownFromDeliveryAddressRaw } from '../src/utils/whatsapp/dropOffTown';

function baseOrder(partial: Partial<orders>): orders {
  return {
    id: 99n,
    order_status: 'confirmed',
    order_type: 'delivery',
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    delivery_man_id: null,
    scheduled: false,
    schedule_at: null,
    created_at: new Date(),
    original_delivery_charge: 0,
    delivery_charge: 0,
    dm_tips: 0,
    distance: 0,
    ...partial,
  } as orders;
}

function testPayoutUsesDeliveryEarningFromOrder() {
  const scenarios: Array<{
    label: string;
    row: { original_delivery_charge: unknown; delivery_charge: unknown; dm_tips: unknown };
    expected: string;
  }> = [
    {
      label: 'original_delivery_charge + tips',
      row: { original_delivery_charge: 12, delivery_charge: 8, dm_tips: 3 },
      expected: '15.00',
    },
    {
      label: 'fallback to delivery_charge when original zero',
      row: { original_delivery_charge: 0, delivery_charge: 18.5, dm_tips: 1.5 },
      expected: '20.00',
    },
    {
      label: 'tips only',
      row: { original_delivery_charge: 0, delivery_charge: 0, dm_tips: 7.25 },
      expected: '7.25',
    },
    {
      label: 'rounding',
      row: { original_delivery_charge: 10.333, delivery_charge: 0, dm_tips: 0.336 },
      expected: '10.67',
    },
  ];

  for (const s of scenarios) {
    const payout = deliveryEarningFromOrder(s.row);
    const vars = buildDriverOrderRequestWhatsappVariables({
      restaurantName: 'Grill',
      dropOffTown: 'Haifa',
      payoutIls: payout,
      orderId: '99',
    });
    assert.strictEqual(vars['3'], s.expected, s.label);
    assert.ok(validateWhatsappTemplateVariables(vars, ['1', '2', '3', '4']), s.label);
  }
  console.log('OK WhatsApp var 3 uses deliveryEarningFromOrder across pricing shapes');
}

function testExcludeAssignedAndHyp() {
  assert.strictEqual(
    isOrderEligibleForDriverOrderRequestWhatsapp(
      baseOrder({ delivery_man_id: 5 as unknown as orders['delivery_man_id'] })
    ),
    false
  );
  assert.strictEqual(
    isOrderEligibleForDriverOrderRequestWhatsapp(
      baseOrder({
        payment_method: 'digital_payment',
        payment_status: 'unpaid',
        order_status: 'pending',
      })
    ),
    false
  );
  assert.strictEqual(
    isOrderEligibleForDriverOrderRequestWhatsapp(baseOrder({ order_status: 'canceled' })),
    false
  );
  console.log('OK order eligibility guards');
}

function testDedupKeyPerDriver() {
  const a = driverOrderRequestWhatsappIdempotencyKey('100', 1);
  const b = driverOrderRequestWhatsappIdempotencyKey('100', 2);
  assert.notStrictEqual(a, b);
  assert.strictEqual(parseDriverIdFromDriverOrderRequestKey(a), 1);
  console.log('OK idempotency per order and driver');
}

function testEnvDefaultOff() {
  const prev = process.env.WHATSAPP_DRIVER_NEW_ORDER_ENABLED;
  delete process.env.WHATSAPP_DRIVER_NEW_ORDER_ENABLED;
  assert.strictEqual(isWhatsappDriverNewOrderEnabled(), false);
  if (prev !== undefined) process.env.WHATSAPP_DRIVER_NEW_ORDER_ENABLED = prev;
  console.log('OK driver WhatsApp env default off');
}

function testDriverVar2DropOffTownFromAddressJson() {
  const town = extractDropOffTownFromDeliveryAddressRaw(
    JSON.stringify({
      address: 'Haifa Rd 1, Haifa, Israel',
      latitude: '32.7940',
      longitude: '34.9896',
    })
  );
  assert.strictEqual(town, 'Haifa');
  const vars = buildDriverOrderRequestWhatsappVariables({
    restaurantName: 'Grill',
    dropOffTown: town!,
    payoutIls: 12,
    orderId: '99',
  });
  assert.strictEqual(vars['2'], 'Haifa');
  assert.ok(!vars['2'].includes('"'));
  console.log('OK driver template var 2 drop-off town from stored address');
}

testPayoutUsesDeliveryEarningFromOrder();
testExcludeAssignedAndHyp();
testDedupKeyPerDriver();
testEnvDefaultOff();
testDriverVar2DropOffTownFromAddressJson();
console.log('All driver order-request WhatsApp tests passed.');