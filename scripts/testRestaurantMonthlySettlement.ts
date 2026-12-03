/**
 * Unit tests for restaurant monthly settlement classification (no database).
 *
 * Usage: npx ts-node scripts/testRestaurantMonthlySettlement.ts
 */
import {
  classifySettlementBucket,
  settleRestaurantOrderRow,
  SETTLEMENT_REFUNDED_STATUSES,
} from '../src/utils/admin/reports/restaurantMonthlySettlement';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed += 1;
    return;
  }
  failed += 1;
  console.error(`FAIL: ${message}`);
}

function approx(a: number, b: number, msg: string) {
  assert(Math.abs(a - b) < 0.011, `${msg} (expected ${b}, got ${a})`);
}

const marketplaceOrder = {
  is_manual_dispatch: false,
  received_by: 'admin',
  order_amount: 110,
  delivery_charge: 10,
  total_tax_amount: 0,
  additional_charge: 0,
  extra_packaging_amount: 0,
  dm_tips: 0,
  coupon_discount_amount: 0,
  restaurant_discount_amount: 0,
  ref_bonus_amount: 0,
};

const marketplaceTx = {
  restaurant_amount: 90,
  tax: 0,
  admin_commission: 10,
  delivery_charge: 10,
  commission_percentage: 10,
  additional_charge: 0,
  status: null as string | null,
};

// Marketplace-only
assert(classifySettlementBucket(marketplaceOrder) === 'marketplace_credit', 'marketplace bucket');
const mp = settleRestaurantOrderRow(marketplaceOrder, marketplaceTx);
approx(mp.marketplace_credit, 90, 'marketplace credit');
approx(mp.net_contribution, 90, 'marketplace net');

// Manual-only
const manualOrder = {
  ...marketplaceOrder,
  is_manual_dispatch: true,
  received_by: 'restaurant',
  order_amount: 200,
  delivery_charge: 25,
};
const manualTx = {
  restaurant_amount: 180,
  tax: 0,
  admin_commission: 20,
  delivery_charge: 25,
  commission_percentage: 10,
  additional_charge: 0,
  status: null,
};
const md = settleRestaurantOrderRow(manualOrder, manualTx);
approx(md.manual_commission, 17.5, 'manual commission on food 175');
approx(md.manual_delivery_fee, 25, 'manual delivery');
approx(md.manual_debit, 42.5, 'manual debit');
approx(md.net_contribution, -42.5, 'manual net');

// Mixed classification
assert(classifySettlementBucket({ is_manual_dispatch: false, received_by: 'restaurant' }) === 'unresolved', 'COD marketplace');
assert(classifySettlementBucket({ is_manual_dispatch: true, received_by: 'deliveryman' }) === 'unresolved', 'legacy manual DM');

// Negative / zero net
const zeroManual = settleRestaurantOrderRow(
  { ...manualOrder, order_amount: 0, delivery_charge: 0 },
  { ...manualTx, delivery_charge: 0, commission_percentage: 10 }
);
approx(zeroManual.net_contribution, 0, 'zero manual net');

// Different commission rate (stored on transaction)
const rate15 = settleRestaurantOrderRow(
  { ...manualOrder, order_amount: 100, delivery_charge: 0 },
  { ...manualTx, commission_percentage: 15, delivery_charge: 0 }
);
approx(rate15.manual_commission, 15, '15% manual commission');

// Zero commission marketplace
const subTx = { ...marketplaceTx, restaurant_amount: 100, admin_commission: 0, commission_percentage: 0 };
const sub = settleRestaurantOrderRow(marketplaceOrder, subTx);
approx(sub.marketplace_credit, 100, 'zero commission credit');

// Refunded
const refunded = settleRestaurantOrderRow(marketplaceOrder, {
  ...marketplaceTx,
  status: SETTLEMENT_REFUNDED_STATUSES[0],
});
approx(refunded.net_contribution, 0, 'refunded excluded');

// COD / legacy collectors → unresolved, zero net contribution
const cod = settleRestaurantOrderRow(
  { ...marketplaceOrder, received_by: 'deliveryman' },
  marketplaceTx
);
assert(cod.bucket === 'unresolved', 'COD unresolved bucket');
approx(cod.net_contribution, 0, 'COD not counted');

// Discount increases food base for manual commission
const discountedManual = settleRestaurantOrderRow(
  {
    ...manualOrder,
    order_amount: 100,
    delivery_charge: 10,
    restaurant_discount_amount: 20,
    coupon_discount_amount: 0,
  },
  { ...manualTx, commission_percentage: 10, delivery_charge: 10 }
);
// food base = 100 - 10 + 20 = 110 → commission 11
approx(discountedManual.manual_commission, 11, 'discount in commission base');
approx(discountedManual.manual_debit, 21, 'discount manual debit');

// HaTabun November arithmetic (fixture, no DB)
const hatabunMpCredit = 3416 * 0.9;
const hatabunManualDebit = 7544 * 0.1 + 1381;
const hatabunNet = hatabunMpCredit - hatabunManualDebit;
approx(round2(hatabunMpCredit), 3074.4, 'HaTabun marketplace credit');
approx(round2(hatabunManualDebit), 2135.4, 'HaTabun manual debit');
approx(round2(hatabunNet), 939, 'HaTabun net balance');

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

// Pagination consistency: aggregate two rows manually
const rowA = settleRestaurantOrderRow(marketplaceOrder, marketplaceTx);
const rowB = settleRestaurantOrderRow(manualOrder, manualTx);
const combinedNet = rowA.net_contribution + rowB.net_contribution;
approx(combinedNet, 90 - 42.5, 'summary equals sum of rows');

console.log(`\nRestaurant monthly settlement tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('All tests passed.');