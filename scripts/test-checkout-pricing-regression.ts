/**
 * Checkout pricing regression: server-only prices, pay-first snapshots, settlement and refunds.
 *
 * Creates and changes data, so it only runs against a disposable database:
 *   CHECKOUT_PRICING_TEST_DB=1 DATABASE_URL=postgresql://... \
 *     node ./node_modules/ts-node/dist/bin.js -T scripts/test-checkout-pricing-regression.ts
 * Prereq on that database: scripts/seedDemoCheckout.ts. No payment gateway is called.
 */
import assert from 'assert';
import { Prisma } from '@prisma/client';
import prisma from '../src/config/database';
import { executePlaceOrder, PlaceOrderError } from '../src/controllers/consumer/placeOrderLogic';
import type { PlaceOrderInput } from '../src/schemas/consumer/Order';
import { createWalletTransaction } from '../src/utils/consumer/walletTransactions';
import { refundCanceledOrderToWallet } from '../src/utils/customerWallet/orderRefund';
import {
  createOrderTransactionIfNeeded,
  ORDER_SETTLEMENT_TX_OPTIONS,
} from '../src/utils/order/createOrderTransaction';
import { resolveCheckoutIdempotency } from '../src/utils/payment/checkoutIdempotency';
import { completePaidCheckoutSnapshot } from '../src/utils/payment/completePaidCheckoutSnapshot';
import { startAtomicPaymentFirstCheckout } from '../src/utils/payment/hypAtomicCheckoutStart';
import { runAtomicVerifiedOrderPayment } from '../src/utils/payment/hypAtomicPaymentCommit';
import {
  findPaymentRequestById,
  markPaymentRequestPaid,
} from '../src/utils/payment/paymentRequestRepository';

if (process.env.CHECKOUT_PRICING_TEST_DB !== '1') {
  console.error('Refusing to run: set CHECKOUT_PRICING_TEST_DB=1 and use a disposable database.');
  process.exit(2);
}

let passed = 0;
const failures: string[] = [];
async function test(name: string, run: () => Promise<void>) {
  try {
    await run();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  ✗ ${name}\n      ${e instanceof Error ? e.message.split('\n').join('\n      ') : e}`);
  }
}
const eq = (actual: unknown, expected: unknown, what: string) =>
  assert.strictEqual(typeof expected === 'number' ? Number(actual) : actual, expected, `${what}: got ${actual}, expected ${expected}`);
const rejects = async (run: Promise<unknown>, status?: number) => {
  const e = await run.then(() => null, (err) => err);
  assert.ok(e, 'expected a rejection');
  if (status) assert.strictEqual(e instanceof PlaceOrderError && e.statusCode, status, `got ${e}`);
};

async function setting(key: string, value: string) {
  const row = await prisma.business_settings.findFirst({ where: { key } });
  if (row) await prisma.business_settings.update({ where: { id: row.id }, data: { value } });
  else await prisma.business_settings.create({ data: { key, value } });
}

type Line = NonNullable<PlaceOrderInput['items']>[number];
type Extra = Partial<PlaceOrderInput>;

async function main() {
  const restaurant = await prisma.restaurants.findFirstOrThrow({ where: { phone: '+972501000010' } });
  const consumer = await prisma.users.findFirstOrThrow({ where: { email: 'consumer@gizra.test' } });
  const driver = await prisma.delivery_men.findFirstOrThrow({ where: { phone: '+972501000003' } });
  const address = await prisma.customer_addresses.findFirstOrThrow({ where: { user_id: Number(consumer.id) } });
  const rid = Number(restaurant.id);
  const uid = Number(consumer.id);

  for (const [k, v] of Object.entries({
    wallet_status: '1', wallet_add_refund: '1', home_delivery: '1', take_away: '1',
    digital_payment: '{"status":1}', cash_on_delivery: '{"status":1}', tax_included: '0',
    dm_tips_status: '1', hyp_pending_order_checkout: '0', additional_charge_status: '0',
    currency: 'ILS', guest_checkout_status: '1',
  })) await setting(k, v);
  await prisma.restaurants.update({ where: { id: restaurant.id }, data: { tax: 10, comission: 10, minimum_order: 0 } });
  await prisma.zones.updateMany({ data: { delivery_distance_calculation_method: 'haversine_road_multiplier' } });
  await prisma.$transaction((tx) => createWalletTransaction(tx, {
    userId: uid, amount: 5000, transactionType: 'add_fund_by_admin', reference: `test-${Date.now()}`, skipStatusCheck: true,
  }));

  const category = await prisma.categories.findFirstOrThrow({ where: { restaurant_id: rid } });
  const food = async (name: string, data: Partial<Prisma.foodUncheckedCreateInput>) =>
    Number((await prisma.food.create({
      data: {
        name, price: 0, restaurant_id: rid, category_id: Number(category.id),
        category_ids: '[]', status: true, stock_type: 'unlimited', ...data,
      } as Prisma.foodUncheckedCreateInput,
    })).id);
  const group = (name: string, options: Array<[string, number]>, extra = {}) => ({
    name, type: 'single', required: 'on', values: options.map(([label, optionPrice]) => ({ label, optionPrice: String(optionPrice) })), ...extra,
  });

  const plain = await food('Plain 50', { price: 50 });
  const fixed = await food('85 minus 20', { price: 85, discount: 20, discount_type: 'amount' });
  const pct = await food('50 minus 20%', { price: 50, discount: 20, discount_type: 'percent' });
  const sizes = await food('Fries 10/20/25', { price: 10, variations: JSON.stringify([group('Size', [['S', 10], ['M', 20], ['L', 25]])]) });
  const upcharge = await food('Burger +0/+8', { price: 40, variations: JSON.stringify([group('Size', [['Regular', 0], ['Large', 8]])]) });
  const limited = await food('Last one', { price: 30, stock_type: 'limited', item_stock: 1, sell_count: 0 } as never);
  const legacyFood = await food('Legacy tables 20', { price: 20, variations: null });
  const addon = Number((await prisma.add_ons.create({ data: { name: 'Cheese', price: 5, restaurant_id: rid, status: true } })).id);
  await prisma.coupons.create({ data: {
    title: 'Ten off', code: 'TEN', discount: 10, discount_type: 'amount', coupon_type: 'default',
    min_purchase: 0, max_discount: 0, status: true, limit: 1000, customer_id: '["all"]', created_by: 'vendor',
    restaurant_id: rid, start_date: new Date(Date.now() - 2 * 864e5), expire_date: new Date(Date.now() + 9 * 864e5),
  } as never });

  const line = (item_id: number, extra: Partial<Line> = {}): Line => ({ item_id, item_type: 'Food', quantity: 1, ...extra } as Line);
  const body = (items: Line[], extra: Extra = {}): PlaceOrderInput => ({
    restaurant_id: rid, payment_method: 'cash_on_delivery', order_type: 'take_away', is_buy_now: true, items, ...extra,
  } as PlaceOrderInput);
  const place = async (p: PlaceOrderInput, userId = uid) => {
    const user = (await prisma.users.findUnique({ where: { id: BigInt(userId) } })) ?? undefined;
    const placed = await executePlaceOrder({ payload: p, userId, isGuest: false, user });
    return prisma.orders.findUniqueOrThrow({ where: { id: placed.order!.id } });
  };
  const quote = async (p: PlaceOrderInput) =>
    (await executePlaceOrder({ payload: p, userId: uid, isGuest: false, dryRun: true })).pricing.order_amount;
  /** Quote and order must agree, whatever the app claims. */
  const total = async (p: PlaceOrderInput, expected: number) => {
    eq(await quote(p), expected, 'quote');
    const order = await place(p);
    eq(order.order_amount, expected, 'order total');
    return order;
  };
  const size = (label: string, optionPrice = 0) => [{ name: 'Size', values: [{ label, optionPrice }] }];

  console.log('\nServer-only prices (tax 10% added)');
  for (const price of [undefined, 1, 45, 50, 500]) {
    await test(`plain ₪50, app price ${price ?? 'missing'}`, async () => { await total(body([line(plain, { price })]), 55); });
  }
  for (const price of [undefined, 65, 85, 1]) {
    await test(`₪85 − ₪20 discounted once, app price ${price ?? 'missing'}`, async () => {
      const o = await total(body([line(fixed, { price })]), 71.5);
      eq(o.restaurant_discount_amount, 20, 'discount');
    });
  }
  await test('₪50 − 20% with already discounted app price', async () => { await total(body([line(pct, { price: 40 })]), 44); });
  await test('app total and tax cannot replace the server ones', async () => {
    const o = await total(body([line(plain)], { order_amount: 54.96, total_tax_amount: 4.96 } as Extra), 55);
    eq(o.total_tax_amount, 5, 'tax');
  });
  await test('quantity 3 with a line-total app price', async () => { await total(body([line(plain, { quantity: 3, price: 150 })]), 165); });

  console.log('\nVariations');
  for (const [label, expected] of [['S', 11], ['M', 22], ['L', 27.5]] as const) {
    await test(`full-price size ${label}`, async () => { await total(body([line(sizes, { variations: size(label) })]), expected); });
  }
  await test('app option price ignored', async () => { await total(body([line(sizes, { price: 1, variations: size('L', 1) })]), 27.5); });
  await test('old app sending base + full option price (10 + 25)', async () => {
    await total(body([line(sizes, { price: 35, variations: size('L', 25) })]), 27.5);
  });
  await test('real up-charge stays added', async () => { await total(body([line(upcharge, { variations: size('Large') })]), 52.8); });
  await test('guest cash order uses the server price', async () => {
    const placed = await executePlaceOrder({ payload: body([line(fixed, { price: 1 })]), userId: 987654, isGuest: true });
    eq(placed.order!.order_amount, 71.5, 'total');
  });
  await test('variations stored in the older tables are charged', async () => {
    const v = await prisma.variations.create({ data: { food_id: legacyFood, name: 'Side', type: 'single', is_required: true, min: 0, max: 0 } as never });
    await prisma.variation_options.create({ data: { food_id: legacyFood, variation_id: Number(v.id), option_name: 'Rice', option_price: 6, stock_type: 'unlimited', total_stock: 0, sell_count: 0 } as never });
    await total(body([line(legacyFood, { variations: [{ name: 'Side', values: [{ label: 'Rice' }] }] })]), 28.6);
  });
  await test('same choice in variations and variation_options charged once', async () => {
    await total(body([line(upcharge, { variations: size('Large'), variation_options: size('Large') })]), 52.8);
  });

  const unnamed = await food('Unnamed sauces', {
    price: 23, variations: JSON.stringify([group('', [['Mayo', 3], ['BBQ', 1]], { type: 'multi', required: 'off' })]),
  });
  await test('options of an unnamed group are charged', async () => {
    const values = [{ label: 'Mayo' }, { label: 'BBQ' }];
    await total(body([line(unnamed, { price: 23, variations: [{ name: '', type: 'multi', values }] })]), 29.7);
    await total(body([line(unnamed, { price: 23, variations: [{ type: 'multi', values }] })]), 29.7);
  });

  console.log('\nCombo');
  const combo = await food('Combo 60', {
    price: 60,
    variations: JSON.stringify([group('Drink', [['Cola', 0], ['Juice', 4]])]),
    combo_definition: JSON.stringify({ enabled: true, slot_count: 2, slot_label: 'Meal' }),
  } as never);
  await test('combo product price ignores the app price', async () => {
    const selections = ['Cola', 'Juice'].map((label, i) => ({
      slot_index: i + 1, variations: [{ name: 'Drink', values: [{ label }] }],
    }));
    await total(body([line(combo, { price: 1, combo_selections: selections })]), 70.4);
  });

  console.log('\nAdd-ons');
  const withAddon = (qty: number | undefined, price?: number) =>
    line(plain, { price, add_on_ids: [addon], add_on_qtys: qty === undefined ? [] : [qty] });
  await test('add-on ₪5 × 2', async () => { await total(body([withAddon(2)]), 66); });
  await test('app price with add-on bundled in', async () => { await total(body([withAddon(1, 55)]), 60.5); });
  await test('inflated app price ignored', async () => { await total(body([withAddon(1, 200)]), 60.5); });
  await test('negative add-on quantity cannot lower the price', async () => { await total(body([withAddon(-9)]), 55); });
  await test('missing quantity counts as 1', async () => { await total(body([withAddon(undefined)]), 60.5); });

  console.log('\nCoupon, referral, wallet, cash, delivery');
  await test('coupon applied after product discount', async () => {
    const o = await total(body([line(fixed, { price: 65 })], { coupon_code: 'TEN' }), 60.5);
    eq(o.coupon_discount_amount, 10, 'coupon'); eq(o.restaurant_discount_amount, 20, 'product discount');
  });
  await test('invalid coupon rejected', async () => { await rejects(place(body([line(plain)], { coupon_code: 'NOPE' })), 403); });
  await test('referral discount on the first order only', async () => {
    for (const [k, v] of Object.entries({
      new_customer_discount_status: '1', new_customer_discount_amount: '10', new_customer_discount_amount_type: 'percentage',
      new_customer_discount_amount_validity: '30', new_customer_discount_validity_type: 'day',
    })) await setting(k, v);
    const friend = await prisma.users.create({ data: {
      f_name: 'Ref', phone: `+97259${Date.now() % 1e7}`, password: 'x', status: true, ref_by: uid, created_at: new Date(),
    } as never });
    const first = await place(body([line(plain, { price: 1 })]), Number(friend.id));
    eq(first.ref_bonus_amount, 5, 'referral'); eq(first.order_amount, 49.5, 'first total');
    eq((await place(body([line(plain)]), Number(friend.id))).order_amount, 55, 'second total');
  });
  const balance = async () => Number((await prisma.users.findUniqueOrThrow({ where: { id: consumer.id } })).wallet_balance);
  let walletOrderId = 0n;
  await test('wallet debited by the server total', async () => {
    const before = await balance();
    const o = await place(body([line(fixed, { price: 1 })], { payment_method: 'wallet', order_amount: 1 } as Extra));
    walletOrderId = o.id;
    eq(o.payment_status, 'paid', 'status');
    eq(Math.round((before - (await balance())) * 100) / 100, 71.5, 'debit');
  });
  await test('cancelled wallet order refunded once, in full', async () => {
    const before = await balance();
    const o = await prisma.orders.update({ where: { id: walletOrderId }, data: { order_status: 'canceled' } });
    const first = await prisma.$transaction((tx) => refundCanceledOrderToWallet(tx, o as never));
    const second = await prisma.$transaction((tx) => refundCanceledOrderToWallet(tx, o as never));
    eq(first.refunded, 71.5, 'refund'); eq(second.refunded, 0, 'second refund');
    eq(Math.round(((await balance()) - before) * 100) / 100, 71.5, 'credit');
  });
  await test('wallet with too little money rejected', async () => {
    const poor = await prisma.users.create({ data: { f_name: 'Poor', phone: `+97258${Date.now() % 1e7}`, password: 'x', status: true } as never });
    await rejects(place(body([line(plain)], { payment_method: 'wallet', order_amount: 0.01 } as Extra), Number(poor.id)), 203);
  });
  await test('DB cart with a stale app price', async () => {
    await prisma.carts.deleteMany({ where: { user_id: uid } });
    await prisma.carts.create({ data: {
      user_id: uid, item_id: fixed, item_type: 'Food', price: 65, quantity: 1n, is_guest: false,
      add_on_ids: '[]', add_on_qtys: '[]', variations: '[]',
    } as never });
    eq((await place(body(undefined as never, { is_buy_now: false }))).order_amount, 71.5, 'total');
    eq(await prisma.carts.count({ where: { user_id: uid } }), 0, 'cart rows left');
  });

  console.log('\nSettlement');
  await test('delivery order settles from the server totals', async () => {
    const o = await place(body([line(fixed, { price: 65 })], {
      payment_method: 'wallet', order_type: 'delivery', delivery_address_id: Number(address.id),
      latitude: address.latitude, longitude: address.longitude, delivery_fee: 0,
    } as Extra));
    const delivery = Number(o.delivery_charge);
    assert.ok(delivery > 0, 'the app cannot zero the delivery fee');
    eq(o.order_amount, Math.round((71.5 + delivery) * 100) / 100, 'total');
    await prisma.$transaction(async (tx) => {
      await tx.orders.update({ where: { id: o.id }, data: { delivery_man_id: Number(driver.id) } });
      assert.ok(await createOrderTransactionIfNeeded(tx, o.id, 'admin'), 'not settled');
    }, ORDER_SETTLEMENT_TX_OPTIONS);
    const t = await prisma.order_transactions.findFirstOrThrow({ where: { order_id: Number(o.id) } });
    eq(t.order_amount, Number(o.order_amount), 'settled amount');
    // Food 65 after the restaurant-funded discount: 10% commission = 6.5; restaurant keeps 58.5 + 6.5 tax.
    eq(t.restaurant_amount, 65, 'restaurant amount');
    eq(t.tax, 6.5, 'settled tax');
  });

  console.log('\nCard payment, pay-first (HYP)');
  const payer = { name: 'T', email: 't@t.t', phone: '1' };
  const start = (p: PlaceOrderInput, idempotencyKey?: string) => startAtomicPaymentFirstCheckout({
    userId: uid, checkoutPayload: p, checkoutPayloadRecord: JSON.parse(JSON.stringify(p)), paymentMethod: 'hyper_pay',
    callback: 'app://cb', paymentPlatform: 'app', payer, userProfile: {}, idempotencyKey,
  });
  const card = (items: Line[], extra: Extra = {}) => body(items, { payment_method: 'digital_payment', ...extra });
  const pay = async (id: string) => {
    await markPaymentRequestPaid({ id, payment_method: 'hypay', transaction_id: `tx-${id}` } as never);
    return (await findPaymentRequestById(id))!;
  };
  const ordersFor = async (id: string) => {
    const p = (await findPaymentRequestById(id))!;
    return prisma.orders.findUniqueOrThrow({ where: { id: BigInt(p.attribute_id!) } });
  };

  await test('price, discount, tax and coupon change after payment: paid total kept', async () => {
    const f = await food('Changing', { price: 85, discount: 20, discount_type: 'amount' });
    const s = await start(card([line(f, { price: 65 })], { coupon_code: 'TEN' }));
    eq(s.amount, 60.5, 'charged');
    await prisma.food.update({ where: { id: BigInt(f) }, data: { price: 200, discount: 0 } });
    await prisma.coupons.updateMany({ where: { code: 'TEN' }, data: { status: false } });
    await prisma.restaurants.update({ where: { id: restaurant.id }, data: { tax: 17 } });
    try {
      const done = await completePaidCheckoutSnapshot({ payment: await pay(s.payment_request_id), userId: uid });
      const o = await prisma.orders.findUniqueOrThrow({ where: { id: done.orderId } });
      eq(o.order_amount, 60.5, 'total'); eq(o.total_tax_amount, 5.5, 'tax'); eq(o.payment_status, 'paid', 'status');
      eq(o.coupon_discount_amount, 10, 'coupon'); eq(o.coupon_code, 'TEN', 'coupon code');
      const d = await prisma.order_details.findFirstOrThrow({ where: { order_id: Number(o.id) } });
      eq(d.price, 85, 'line price'); eq(d.discount_on_food, 20, 'line discount');
    } finally {
      await prisma.coupons.updateMany({ where: { code: 'TEN' }, data: { status: true } });
      await prisma.restaurants.update({ where: { id: restaurant.id }, data: { tax: 10 } });
    }
  });
  await test('older app calls place order after paying, with other items and prices', async () => {
    const s = await start(card([line(plain)]));
    await pay(s.payment_request_id);
    const p = card([line(fixed, { quantity: 9, price: 1 })], { payment_request_id: s.payment_request_id, order_amount: 3, order_note: 'no onions' } as Extra);
    const o = await place(p);
    eq(o.order_amount, 55, 'total'); eq(o.order_note, 'no onions', 'note');
    const d = await prisma.order_details.findMany({ where: { order_id: Number(o.id) } });
    eq(d.length, 1, 'lines'); eq(d[0].food_id, plain, 'food');
    eq((await place(p)).id, o.id, 'repeat returns the same order');
  });
  await test('app and worker finishing one payment at once create one order', async () => {
    const s = await start(card([line(plain)]));
    const payment = await pay(s.payment_request_id);
    const before = await prisma.orders.count();
    const r = await Promise.allSettled([
      place(card([line(plain)], { payment_request_id: s.payment_request_id } as Extra)),
      completePaidCheckoutSnapshot({ payment, userId: uid }),
      place(card([line(plain)], { payment_request_id: s.payment_request_id } as Extra)),
      completePaidCheckoutSnapshot({ payment, userId: uid }),
    ]);
    const failed = r.filter((x) => x.status === 'rejected').map((x) => String((x as PromiseRejectedResult).reason));
    eq(failed.length, 0, `rejections ${failed.join(' | ')}`);
    eq((await prisma.orders.count()) - before, 1, 'orders created');
  });
  await test('unpaid payment and another customer cannot use it', async () => {
    const s = await start(card([line(plain)]));
    await rejects(place(card([line(plain)], { payment_request_id: s.payment_request_id } as Extra)), 403);
    await pay(s.payment_request_id);
    await rejects(place(card([line(plain)], { payment_request_id: s.payment_request_id } as Extra), uid + 1), 403);
    await place(card([line(plain)], { payment_request_id: s.payment_request_id } as Extra));
  });
  await test('sold out after payment: no order, payment stays available for recovery', async () => {
    const s = await start(card([line(limited)]));
    const payment = await pay(s.payment_request_id);
    await place(body([line(limited)]));
    await rejects(completePaidCheckoutSnapshot({ payment, userId: uid }));
    eq((await findPaymentRequestById(payment.id))!.attribute, 'order_checkout', 'payment');
    await prisma.$executeRaw`UPDATE payment_requests SET attribute = 'test_done' WHERE id = ${payment.id}`;
  });
  await test('same idempotency key returns the same payment', async () => {
    const p = card([line(plain)]);
    const record = JSON.parse(JSON.stringify(p));
    const s = await start(p, `key-${Date.now()}`);
    const key = (await prisma.$queryRaw<Array<{ idempotency_key: string }>>`
      SELECT idempotency_key FROM checkout_idempotency_keys WHERE payment_request_id = ${s.payment_request_id}`)[0].idempotency_key;
    const again = await resolveCheckoutIdempotency({ idempotencyKey: key, userId: uid, checkoutPayload: record } as never);
    assert.ok(JSON.stringify(again).includes(s.payment_request_id), `got ${JSON.stringify(again)}`);
  });

  console.log('\nCard payments started before this release (no snapshot)');
  const oldPayment = async (p: PlaceOrderInput, amount: number) => {
    const s = await start(p);
    const row = (await findPaymentRequestById(s.payment_request_id))!;
    const data = JSON.parse(row.additional_data!);
    assert.ok(data.pricing_snapshot, 'new payments must have a snapshot');
    delete data.pricing_snapshot;
    await prisma.$executeRaw`UPDATE payment_requests SET additional_data = ${JSON.stringify(data)}, payment_amount = ${amount} WHERE id = ${row.id}`;
    return pay(row.id);
  };
  const legacyCases: Array<[string, PlaceOrderInput, number]> = [
    ['double-discounted price 45 + tax', card([line(fixed, { price: 65 })]), 49.5],
    ['size charged as 10 + 25', card([line(sizes, { variations: size('L'), price: 35 })]), 38.5],
  ];
  for (const [name, p, amount] of legacyCases) {
    await test(`still completes at the paid amount: ${name}`, async () => {
      const payment = await oldPayment(p, amount);
      const done = await completePaidCheckoutSnapshot({ payment, userId: uid });
      eq((await prisma.orders.findUniqueOrThrow({ where: { id: done.orderId } })).order_amount, amount, 'total');
    });
  }
  await test('damaged snapshot is never repriced', async () => {
    const s = await start(card([line(plain)]));
    const row = await pay(s.payment_request_id);
    const data = { ...JSON.parse(row.additional_data!), pricing_snapshot: { version: 99 } };
    await prisma.$executeRaw`UPDATE payment_requests SET additional_data = ${JSON.stringify(data)} WHERE id = ${row.id}`;
    await rejects(completePaidCheckoutSnapshot({ payment: (await findPaymentRequestById(row.id))!, userId: uid }), 403);
    await prisma.$executeRaw`UPDATE payment_requests SET attribute = 'test_done' WHERE id = ${row.id}`;
  });

  console.log('\nCard payment, pending order (HYP)');
  process.env.HYP_PENDING_ORDER_CHECKOUT = '1';
  await test('order and charge use the server total; price change does not matter', async () => {
    const f = await food('Pending flow', { price: 85, discount: 20, discount_type: 'amount' });
    const s = await start(card([line(f, { price: 65 })], { order_amount: 71.46 } as Extra));
    assert.ok(s.pending_order, 'pending-order flow is off');
    eq(s.amount, 71.5, 'charged');
    await prisma.food.update({ where: { id: BigInt(f) }, data: { price: 1 } });
    await runAtomicVerifiedOrderPayment({
      paymentRequestId: s.payment_request_id, hypTransactionId: `hyp-${Date.now()}`, gatewaySign: null,
    } as never);
    const o = await ordersFor(s.payment_request_id);
    eq(o.order_amount, 71.5, 'total'); eq(o.payment_status, 'paid', 'status');
  });

  console.log(failures.length ? `\nFAILED ${failures.length}, passed ${passed}` : `\nPASSED ${passed}`);
}

main()
  .catch((e) => { console.error(e); failures.push('setup'); })
  .finally(async () => {
    await new Promise((r) => setTimeout(r, 1500));
    await prisma.$disconnect();
    process.exit(failures.length ? 1 : 0);
  });
