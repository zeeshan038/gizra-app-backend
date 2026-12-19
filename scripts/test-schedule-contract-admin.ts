/**
 * Schedule contract, admin alert eligibility, All Orders scope (no DB).
 */
import assert from 'assert';
import {
  formatScheduleDisplay,
  mapOrderScheduleContract,
} from '../src/utils/order/scheduleContract';
import { isMarketplaceDeliveryPreorder } from '../src/utils/order/marketplacePreorder';
import { isOrderEligibleForAdminIncomingNotification } from '../src/utils/admin/orders/adminIncomingOrderEligibility';
import {
  adminOrderListNeedsScheduleWindow,
  orderScheduledInWhere,
} from '../src/utils/admin/orders/orderScopeHelpers';
import {
  passesDriverPoolSchedulePolicy,
} from '../src/utils/deliveryman/orderHelpers';
import {
  orderNoteLooksLikeDeliveryAddress,
  resolveDriverFacingOrderNotes,
} from '../src/utils/order/orderNoteDelivery';
import type { orders } from '@prisma/client';

const TZ = 'Asia/Jerusalem';

function testFormatDisplay() {
  const winter = new Date('2026-12-20T17:30:00.000Z');
  const label = formatScheduleDisplay(winter, TZ);
  assert.ok(label.includes('Sunday'), label);
  assert.ok(label.includes('20/12/2026'), label);
  assert.ok(label.match(/at \d{2}:\d{2}/), label);
  console.log('OK schedule display', label);
}

function testAsapVsPreorderContract() {
  const placed = new Date('2026-06-15T12:00:00.000Z');
  const asap = mapOrderScheduleContract(
    {
      scheduled: false,
      schedule_at: placed,
      created_at: placed,
    },
    TZ
  );
  assert.strictEqual(asap.is_preorder, false);
  assert.strictEqual(asap.schedule_display, null);

  const legacyMislabeled = mapOrderScheduleContract(
    {
      scheduled: true,
      schedule_at: placed,
      created_at: placed,
    },
    TZ
  );
  assert.strictEqual(legacyMislabeled.is_preorder, false);
  assert.strictEqual(legacyMislabeled.schedule_display, null);
  console.log('OK asap and legacy mislabeled contracts');
}

function testTomorrowPreorder() {
  const created = new Date();
  const tomorrow = new Date(created.getTime() + 24 * 60 * 60_000);
  const row = mapOrderScheduleContract(
    {
      scheduled: true,
      schedule_at: tomorrow,
      created_at: created,
    },
    TZ
  );
  assert.strictEqual(row.is_preorder, true);
  assert.ok(row.schedule_display);
  console.log('OK tomorrow preorder', row.schedule_display);
}

function testAdminAlertEligibility() {
  assert.strictEqual(
    isOrderEligibleForAdminIncomingNotification({
      checked: false,
      payment_method: 'cash_on_delivery',
      order_status: 'pending',
      order_type: 'delivery',
      is_manual_dispatch: false,
    }),
    true
  );
  assert.strictEqual(
    isOrderEligibleForAdminIncomingNotification({
      checked: false,
      payment_method: 'digital_payment',
      order_status: 'pending',
      order_type: 'delivery',
      is_manual_dispatch: false,
    }),
    false
  );
  assert.strictEqual(
    isOrderEligibleForAdminIncomingNotification({
      checked: false,
      payment_method: 'digital_payment',
      order_status: 'confirmed',
      order_type: 'delivery',
      is_manual_dispatch: false,
    }),
    true
  );
  console.log('OK admin alert eligibility');
}

function testAllOrdersNoScheduleWindow() {
  assert.strictEqual(adminOrderListNeedsScheduleWindow('all', {}), false);
  assert.strictEqual(adminOrderListNeedsScheduleWindow('pending', {}), true);
  console.log('OK all orders bypasses 30m window');
}

function testDriverPoolUnchanged() {
  const placed = new Date();
  const far = new Date(placed.getTime() + 5 * 60 * 60_000);
  const preorder = {
    scheduled: true,
    schedule_at: far,
    created_at: placed,
  } as orders;
  assert.strictEqual(isMarketplaceDeliveryPreorder(preorder), true);
  assert.strictEqual(passesDriverPoolSchedulePolicy(preorder), false);
  const soon = new Date(placed.getTime() + 30 * 60_000);
  const inWindow = { ...preorder, schedule_at: soon } as orders;
  assert.strictEqual(passesDriverPoolSchedulePolicy(inWindow), true);
  console.log('OK driver pool policy unchanged');
}

function testScheduledInWhereStillFiltersPending() {
  const w = orderScheduledInWhere(30);
  assert.ok(w.OR);
  console.log('OK orderScheduledInWhere structure');
}

function testOrderNoteNotAddress() {
  const parsed = {
    address:
      'Punjab Cash and Carry, Abbasi Plaza, Shalimar Market، Soan Gardens Block E Islamabad, 46000, Pakistan',
    road: '2',
    house: '2',
    floor: '7th',
    contact_person_number: '123456789',
  };
  const badNote = `${parsed.address} | Street: 2 | House: 2 | Floor: 7th | Phone: 123456789`;
  assert.strictEqual(orderNoteLooksLikeDeliveryAddress(badNote, parsed), true);
  const notes = resolveDriverFacingOrderNotes({
    order_note: badNote,
    delivery_instruction: null,
    deliveryParsed: parsed,
  });
  assert.strictEqual(notes.order_note, null);
  const withDriverNote = resolveDriverFacingOrderNotes({
    order_note: badNote,
    delivery_instruction: 'Ring the bell',
    deliveryParsed: parsed,
  });
  assert.strictEqual(withDriverNote.delivery_instruction, 'Ring the bell');
  const realNote = resolveDriverFacingOrderNotes({
    order_note: 'Extra ketchup please',
    delivery_instruction: null,
    deliveryParsed: parsed,
  });
  assert.strictEqual(realNote.order_note, 'Extra ketchup please');
  console.log('OK order_note vs delivery address');
}

testOrderNoteNotAddress();
testFormatDisplay();
testAsapVsPreorderContract();
testTomorrowPreorder();
testAdminAlertEligibility();
testAllOrdersNoScheduleWindow();
testDriverPoolUnchanged();
testScheduledInWhereStillFiltersPending();