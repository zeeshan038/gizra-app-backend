/**
 * Incoming-order WhatsApp Phase 1 (no Twilio network).
 */
import assert from 'assert';
import {
  aggregateIncomingOrderWhatsappLeg,
  interpretRestaurantNewOrderWhatsappEnqueue,
} from '../src/utils/whatsapp/restaurantNotify';
import {
  buildRestaurantNewOrderV3Variables,
  buildSuperAdminNewOrderVariables,
  resolveOrderNumberForTemplate,
  whatsappIdempotencyKey,
} from '../src/utils/whatsapp/incomingOrderWhatsapp';
import {
  extractDropOffTownFromDeliveryAddressRaw,
  localityFromFormattedAddressLine,
  resolveDropOffTown,
} from '../src/utils/whatsapp/dropOffTown';
import { localizedOrderTypeLabel } from '../src/utils/whatsapp/orderTypeLabels';
import {
  isWhatsappRestaurantNewOrderV3Enabled,
  isWhatsappSuperAdminNewOrderEnabled,
} from '../src/utils/whatsapp/config';
import { parseSuperAdminRecipientsJson } from '../src/utils/whatsapp/incomingOrderWhatsappSettings';
import { areFulfillmentChannelsComplete } from '../src/utils/payment/fulfillmentChannelDispatch';

function testV3Variables() {
  const vars = buildRestaurantNewOrderV3Variables({
    restaurantName: 'Cafe',
    orderNumber: 'POS-12',
    orderId: '1001',
    orderAmount: 42.5,
    orderType: 'delivery',
    locale: 'he',
  });
  assert.strictEqual(vars['1'], 'Cafe');
  assert.strictEqual(vars['2'], 'POS-12');
  assert.strictEqual(vars['3'], '42.50');
  assert.strictEqual(vars['4'], localizedOrderTypeLabel('delivery', 'he'));
  assert.strictEqual(vars['5'], '1001');
  console.log('OK restaurant V3 variables');
}

function testSuperAdminVariables() {
  const vars = buildSuperAdminNewOrderVariables({
    restaurantName: 'Cafe',
    dropOffTown: 'Tel Aviv',
    orderAmount: 10,
  });
  assert.strictEqual(Object.keys(vars).sort().join(','), '1,2,3');
  assert.strictEqual(vars['3'], '10.00');
  console.log('OK super admin variables');
}

function testIdempotencyPerRecipient() {
  const a = whatsappIdempotencyKey('restaurant_new_order_v3', '99', '+972501234567');
  const b = whatsappIdempotencyKey('restaurant_new_order_v3', '99', '+972501234567');
  const c = whatsappIdempotencyKey('restaurant_new_order_v3', '99', '+972509999999');
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, c);
  console.log('OK idempotency per order type and phone');
}

function testOrderNumberPrefersRef() {
  assert.strictEqual(
    resolveOrderNumberForTemplate({ id: 100n, restaurant_order_ref: 'T-7' }),
    'T-7'
  );
  assert.strictEqual(
    resolveOrderNumberForTemplate({ id: 100n, restaurant_order_ref: null }),
    '100'
  );
  console.log('OK order number template field');
}

function testAggregateLeg() {
  const ok = aggregateIncomingOrderWhatsappLeg([
    interpretRestaurantNewOrderWhatsappEnqueue({ id: '1', status: 'queued' }),
    interpretRestaurantNewOrderWhatsappEnqueue({ id: '2', status: 'queued' }),
  ]);
  assert.strictEqual(ok.stampChannel, true);
  const partial = aggregateIncomingOrderWhatsappLeg([
    interpretRestaurantNewOrderWhatsappEnqueue({ id: '1', status: 'queued' }),
    interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'invalid_phone',
    }),
  ]);
  assert.strictEqual(partial.stampChannel, false);
  console.log('OK aggregate multi-recipient leg');
}

function testSuperAdminIntentionalSkip() {
  const skip = interpretRestaurantNewOrderWhatsappEnqueue({
    id: '0',
    status: 'skipped',
    skipped: 'super_admin_new_order_disabled',
  });
  assert.strictEqual(skip.stampChannel, true);
  console.log('OK super admin disabled is intentional skip');
}

function testFulfillmentWhatsappSplitColumns() {
  const now = new Date();
  const partial = {
    notify_socket_at: now,
    notify_fcm_at: now,
    notify_customer_order_at: now,
    notify_whatsapp_at: null,
    notify_whatsapp_restaurant_at: now,
    notify_whatsapp_admin_at: null,
    pos_enqueued_at: now,
  };
  assert.strictEqual(areFulfillmentChannelsComplete(partial), false);
  const full = {
    ...partial,
    notify_whatsapp_admin_at: now,
    notify_whatsapp_at: now,
  };
  assert.strictEqual(areFulfillmentChannelsComplete(full), true);
  console.log('OK fulfillment whatsapp split completion');
}

function testV3DefaultOff() {
  const prev = process.env.WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED;
  delete process.env.WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED;
  assert.strictEqual(isWhatsappRestaurantNewOrderV3Enabled(), false);
  if (prev !== undefined) process.env.WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED = prev;
  assert.strictEqual(isWhatsappSuperAdminNewOrderEnabled(), false);
  console.log('OK V3 and super admin default off');
}

function testRecipientsJsonParse() {
  const parsed = parseSuperAdminRecipientsJson(
    JSON.stringify([
      { phone: '0501234567', locale: 'en', enabled: true },
      { phone: 'bad', enabled: true },
    ])
  );
  assert.strictEqual(parsed.length, 1);
  assert.ok(parsed[0]!.phone.startsWith('+972'));
  console.log('OK super admin recipients JSON normalize');
}

function testDropOffTownFromJsonSnapshot() {
  const snapshot = JSON.stringify({
    contact_person_name: 'WA Tester',
    contact_person_number: '+923012631172',
    address: 'Dizengoff St 100, Tel Aviv-Yafo, Israel',
    latitude: '32.08088',
    longitude: '34.78057',
    road: '',
    house: '',
    floor: '',
  });
  assert.strictEqual(extractDropOffTownFromDeliveryAddressRaw(snapshot), 'Tel Aviv-Yafo');
  assert.strictEqual(
    localityFromFormattedAddressLine('12 Herzl St, Tel Aviv, Israel'),
    'Tel Aviv'
  );
  assert.strictEqual(localityFromFormattedAddressLine('Jerusalem, Israel'), 'Jerusalem');
  assert.strictEqual(extractDropOffTownFromDeliveryAddressRaw('Ramat Gan, Israel'), 'Ramat Gan');
  const coordsOnly = extractDropOffTownFromDeliveryAddressRaw(
    JSON.stringify({ address: '32.0853, 34.7818', latitude: '32.0853', longitude: '34.7818' })
  );
  assert.strictEqual(coordsOnly, null);
  const malformed = extractDropOffTownFromDeliveryAddressRaw(snapshot);
  assert.ok(!malformed?.includes('latitude'));
  assert.ok(!malformed?.includes('{'));
  console.log('OK drop-off town from delivery address JSON');
}

async function testResolveDropOffTownOrderTypes() {
  assert.strictEqual(
    await resolveDropOffTown({
      order_type: 'take_away',
      delivery_address: null,
      zone_id: null,
    }),
    'Takeaway'
  );
  console.log('OK resolveDropOffTown non-delivery labels');
}

async function main() {
  testV3Variables();
  testSuperAdminVariables();
  testIdempotencyPerRecipient();
  testOrderNumberPrefersRef();
  testAggregateLeg();
  testSuperAdminIntentionalSkip();
  testFulfillmentWhatsappSplitColumns();
  testV3DefaultOff();
  testRecipientsJsonParse();
  testDropOffTownFromJsonSnapshot();
  await testResolveDropOffTownOrderTypes();
  console.log('All incoming-order WhatsApp tests passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});