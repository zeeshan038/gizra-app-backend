/**
 * Promo Studio campaign discount regression.
 * Disposable database only (same guard and seed as test-checkout-pricing-regression.ts):
 *   CHECKOUT_PRICING_TEST_DB=1 DATABASE_URL=... node ./node_modules/ts-node/dist/bin.js -T scripts/test-campaign-discounts.ts
 */
import assert from 'assert';
import prisma from '../src/config/database';
import { executePlaceOrder } from '../src/controllers/consumer/placeOrderLogic';
import { formatRestaurantMenuFoodsBatch } from '../src/utils/consumer/restaurantMenuHelpers';
import { formatConsumerCartLines, parsePrismaCartRow } from '../src/utils/consumer/cartLineFormatter';
import { loadActiveDiscountRestaurantIds } from '../src/utils/consumer/restaurantDiscoverHelpers';
import { grantManualBonusCredits } from '../src/utils/promoStudio/adCreditService';
import { endCampaignEarly } from '../src/utils/promoStudio/campaignManagementService';
import {
  approveAdminCampaign,
  createVendorDraftCampaign,
  describeCampaign,
  submitVendorCampaign,
} from '../src/utils/promoStudio/campaignService';
import { updateDraftCampaignText } from '../src/utils/promoStudio/banner/bannerGenerationService';
import { validateCampaignProduct, PROMO_PRODUCT_SELECT } from '../src/utils/promoStudio/productDiscount';
import { buildConsumerPromoStudioCarousel } from '../src/utils/promoStudio/carousel/carouselService';
import { startAtomicPaymentFirstCheckout } from '../src/utils/payment/hypAtomicCheckoutStart';
import { completePaidCheckoutSnapshot } from '../src/utils/payment/completePaidCheckoutSnapshot';
import { findPaymentRequestById, markPaymentRequestPaid } from '../src/utils/payment/paymentRequestRepository';

if (process.env.CHECKOUT_PRICING_TEST_DB !== '1') {
  console.error('Refusing to run: set CHECKOUT_PRICING_TEST_DB=1 and use a disposable database.');
  process.exit(2);
}

let passed = 0;
const failures: string[] = [];
async function test(name: string, run: () => Promise<void>) {
  try { await run(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { failures.push(name); console.log(`  ✗ ${name}\n      ${e instanceof Error ? e.message.split('\n').join('\n      ') : e}`); }
}
const eq = (actual: unknown, expected: unknown, what: string) =>
  assert.strictEqual(typeof expected === 'number' ? Number(actual) : actual, expected, `${what}: got ${actual}, expected ${expected}`);

async function setting(key: string, value: string) {
  const row = await prisma.business_settings.findFirst({ where: { key } });
  if (row) await prisma.business_settings.update({ where: { id: row.id }, data: { value } });
  else await prisma.business_settings.create({ data: { key, value } });
}

async function main() {
  const restaurant = await prisma.restaurants.findFirstOrThrow({ where: { phone: '+972501000010' } });
  const consumer = await prisma.users.findFirstOrThrow({ where: { email: 'consumer@gizra.test' } });
  const rid = Number(restaurant.id);
  const uid = Number(consumer.id);
  for (const [k, v] of Object.entries({
    home_delivery: '1', take_away: '1', digital_payment: '{"status":1}', cash_on_delivery: '{"status":1}',
    tax_included: '0', additional_charge_status: '0', currency: 'ILS', promo_studio_enabled: '1',
    promo_studio_max_active_banners: '20', hyp_pending_order_checkout: '0',
  })) await setting(k, v);
  const rollout = async (on: boolean, ids = String(rid)) => {
    await setting('promo_campaign_discounts_enabled', on ? '1' : '0');
    await setting('promo_campaign_discounts_restaurant_ids', ids);
  };
  await prisma.restaurants.update({ where: { id: restaurant.id }, data: { tax: 0, minimum_order: 0 } });

  const category = await prisma.categories.findFirstOrThrow({ where: { restaurant_id: rid } });
  const food = async (name: string, data: Record<string, unknown>) =>
    Number((await prisma.food.create({ data: { name, restaurant_id: rid, category_id: Number(category.id),
      category_ids: '[]', status: true, stock_type: 'unlimited', ...data } as never })).id);
  const a = await food('A 100', { price: 100 });
  const b = await food('B 100 minus 30%', { price: 100, discount: 30, discount_type: 'percent' });
  const c = await food('C 40', { price: 40 });
  const v = await food('Sizes 20', { price: 20, discount: 5, discount_type: 'amount', variations: JSON.stringify([
    { name: 'Size', type: 'single', required: 'on', values: [{ label: 'S', optionPrice: '0' }, { label: 'L', optionPrice: '80' }] }]) });

  let n = 0;
  const campaign = async (data: Record<string, unknown>) => prisma.promo_studio_campaigns.create({ data: {
    restaurant_id: BigInt(rid), headline: 'Tasty', credit_reservation_reference: `t:${Date.now()}:${n++}`,
    status: 'active', approved_at: new Date(), starts_at: new Date(Date.now() - 1000),
    expires_at: new Date(Date.now() + 864e5), banner_image: 'x.png', banner_source: 'ai', menu_food_id: BigInt(a),
    promo_discount_type: 'amount', promo_discount_value: 15, promo_scope: 'product', ...data,
  } as never });
  const set = (id: bigint, data: Record<string, unknown>) =>
    prisma.promo_studio_campaigns.update({ where: { id }, data: data as never });

  const line = (item_id: number, extra: Record<string, unknown> = {}) => ({ item_id, item_type: 'Food', quantity: 1, ...extra });
  const body = (items: unknown[], extra: Record<string, unknown> = {}) =>
    ({ restaurant_id: rid, payment_method: 'cash_on_delivery', order_type: 'take_away', is_buy_now: true, items, ...extra }) as never;
  const quote = async (id: number, extra?: Record<string, unknown>) =>
    (await executePlaceOrder({ payload: body([line(id, extra)]), userId: uid, isGuest: false, dryRun: true })).pricing.order_amount;
  const order = async (payload: never) => {
    const placed = await executePlaceOrder({ payload, userId: uid, isGuest: false });
    const o = await prisma.orders.findUniqueOrThrow({ where: { id: placed.order!.id } });
    const d = await prisma.order_details.findFirstOrThrow({ where: { order_id: Number(o.id) } });
    return { o, d };
  };
  const menu = async (id: number) =>
    (await formatRestaurantMenuFoodsBatch([await prisma.food.findUniqueOrThrow({ where: { id: BigInt(id) } })] as never))[0] as any;

  const fixed = await campaign({});
  console.log('\nRollout switch');
  await test('off by default: no change anywhere', async () => {
    eq(await quote(a), 100, 'quote'); eq((await menu(a)).discount, 0, 'menu');
  });
  await test('on, but restaurant not allowlisted', async () => {
    await rollout(true, '999999'); eq(await quote(a), 100, 'quote');
  });
  await rollout(true);

  console.log('\nFixed product campaign, ₪15');
  await test('menu, quote, order and attribution agree', async () => {
    const m = await menu(a);
    eq(m.price, 100, 'menu price'); eq(m.discount, 15, 'menu discount'); eq(m.discounted_price, 85, 'menu final');
    eq(await quote(a, { price: 1 }), 85, 'quote');
    const { o, d } = await order(body([line(a, { quantity: 2, price: 85 })]));
    eq(o.order_amount, 170, 'total'); eq(o.restaurant_discount_amount, 30, 'discount'); eq(o.discount_on_product_by, 'vendor', 'funding');
    eq(d.discount_source, 'campaign', 'source'); eq(d.promo_campaign_id, Number(fixed.id), 'campaign id'); eq(d.discount_on_food, 15, 'line');
  });
  await test('other products unaffected', async () => { eq(await quote(c), 40, 'quote'); });
  await test('cart shows the same price and keeps the stored one', async () => {
    const row = await prisma.carts.create({ data: { user_id: uid, item_id: a, item_type: 'Food', price: 100, quantity: 2n,
      is_guest: false, add_on_ids: '[]', add_on_qtys: '[]', variations: '[]' } as never });
    const [l] = (await formatConsumerCartLines([parsePrismaCartRow(row)])) as any[];
    eq(l.price, 100, 'stored'); eq(l.discounted_unit_price, 85, 'unit'); eq(l.discounted_line_total, 170, 'line');
    await prisma.carts.delete({ where: { id: row.id } });
  });
  await test('discounted-restaurant filter includes it', async () => {
    await prisma.food.updateMany({ where: { restaurant_id: rid }, data: { discount: 0 } });
    assert.ok((await loadActiveDiscountRestaurantIds([restaurant.id] as never)).some((x) => Number(x) === rid));
    await prisma.food.update({ where: { id: BigInt(b) }, data: { discount: 30 } });
    await prisma.food.update({ where: { id: BigInt(v) }, data: { discount: 5 } });
  });

  console.log('\nTiming');
  for (const [name, data] of [
    ['expired (worker not yet run)', { expires_at: new Date(Date.now() - 1) }],
    ['not started', { starts_at: new Date(Date.now() + 6e4) }],
    ['ended early', { status: 'expired', expires_at: new Date() }],
    ['pending approval', { status: 'pending', approved_at: null }],
    ['deleted', { deleted_at: new Date() }],
  ] as const) {
    await test(name, async () => {
      await set(fixed.id, data);
      eq(await quote(a), 100, 'quote'); eq((await menu(a)).discount, 0, 'menu');
      await set(fixed.id, { status: 'active', approved_at: new Date(), deleted_at: null,
        starts_at: new Date(Date.now() - 1000), expires_at: new Date(Date.now() + 864e5) });
    });
  }

  console.log('\nRestaurant-wide 20%');
  const wide = await campaign({ promo_scope: 'restaurant', promo_discount_type: 'percent', promo_discount_value: 20 });
  await test('larger discount wins, never stacked', async () => {
    eq(await quote(c), 32, 'campaign only');
    eq(await quote(a), 80, '20% beats ₪15');
    eq(await quote(b), 70, 'product 30% beats campaign');
    const { d } = await order(body([line(b)]));
    eq(d.discount_source, 'product', 'source'); eq(d.promo_campaign_id, null, 'no campaign');
  });
  await test('winner can differ by size', async () => {
    const size = (label: string) => ({ variations: [{ name: 'Size', values: [{ label }] }] });
    eq(await quote(v, size('S')), 15, 'product ₪5 beats 20% of 20');
    eq(await quote(v, size('L')), 80, '20% beats ₪5 on 100');
  });
  await test('coupon applies after the campaign discount', async () => {
    await prisma.coupons.create({ data: { title: 'Ten', code: `T${Date.now()}`, discount: 10, discount_type: 'amount',
      coupon_type: 'default', min_purchase: 0, max_discount: 0, status: true, limit: 100, customer_id: '["all"]',
      created_by: 'vendor', restaurant_id: rid, start_date: new Date(Date.now() - 2 * 864e5),
      expire_date: new Date(Date.now() + 9 * 864e5) } as never });
    const code = (await prisma.coupons.findFirstOrThrow({ orderBy: { id: 'desc' } })).code;
    const q = await executePlaceOrder({ payload: body([line(c)], { coupon_code: code }), userId: uid, isGuest: false, dryRun: true });
    eq(q.pricing.order_amount, 22, 'total');
  });
  await test('switching off stops it immediately', async () => { await rollout(false); eq(await quote(c), 40, 'quote'); await rollout(true); });

  console.log('\nPay-first card payment');
  await test('campaign ends mid-payment: paid amount and attribution kept', async () => {
    const payload = body([line(c)], { payment_method: 'digital_payment' }) as any;
    const s = await startAtomicPaymentFirstCheckout({ userId: uid, checkoutPayload: payload, checkoutPayloadRecord: payload,
      paymentMethod: 'hyper_pay', callback: 'app://x', paymentPlatform: 'app', payer: { name: 'x', email: 'x', phone: '1' }, userProfile: {} });
    eq(s.amount, 32, 'charged');
    await set(wide.id, { status: 'expired', expires_at: new Date() });
    await markPaymentRequestPaid({ id: s.payment_request_id, payment_method: 'hypay', transaction_id: `x${Date.now()}` } as never);
    const done = await completePaidCheckoutSnapshot({ payment: (await findPaymentRequestById(s.payment_request_id))!, userId: uid });
    const o = await prisma.orders.findUniqueOrThrow({ where: { id: done.orderId } });
    const d = await prisma.order_details.findFirstOrThrow({ where: { order_id: Number(o.id) } });
    eq(o.order_amount, 32, 'total'); eq(d.discount_source, 'campaign', 'source'); eq(d.promo_campaign_id, Number(wide.id), 'campaign id');
  });

  console.log('\nConfiguration, approval, carousel');
  const draft = await campaign({ status: 'draft', approved_at: null, starts_at: null, expires_at: null,
    promo_discount_type: null, promo_discount_value: null, promo_scope: null, menu_food_id: BigInt(c) });
  const patch = (p: Record<string, unknown>) =>
    updateDraftCampaignText({ restaurantId: rid, campaignId: Number(draft.id), patch: p as never });
  await test('invalid configurations rejected', async () => {
    await assert.rejects(patch({ promo_discount_type: 'amount', promo_discount_value: 40 }), /lower than the product price/);
    await assert.rejects(patch({ promo_discount_type: 'amount', promo_discount_value: 5, promo_scope: 'restaurant' }), /percentage/);
    await assert.rejects(patch({ promo_discount_type: 'percent', promo_discount_value: 100 }), /below 100/);
    await rollout(false);
    await assert.rejects(patch({ promo_discount_type: 'percent', promo_discount_value: 10 }), /not enabled/);
    await rollout(true);
  });
  await test('valid configuration saved, then removable', async () => {
    eq((await patch({ promo_discount_type: 'percent', promo_discount_value: 25 })).campaign_discount?.scope, 'product', 'scope');
    eq((await patch({ promo_discount_type: null })).campaign_discount, null, 'removed');
  });
  await test('banner claim must match the campaign discount', async () => {
    await patch({ promo_discount_type: 'percent', promo_discount_value: 25 });
    const product = await prisma.food.findUniqueOrThrow({ where: { id: BigInt(c) }, select: PROMO_PRODUCT_SELECT });
    const row = await prisma.promo_studio_campaigns.findUniqueOrThrow({ where: { id: draft.id } });
    eq(validateCampaignProduct({ ...row, headline: '25% off' }, product, true).claimed_discount_value, 25, 'claim');
    assert.throws(() => validateCampaignProduct({ ...row, headline: '40% off' }, product, true), /does not match/);
    eq((await describeCampaign(row)).discount?.discounted_price, 30, 'preview');
  });
  await test('approval refused while the feature is off', async () => {
    await set(draft.id, { status: 'pending', submitted_at: new Date() });
    await rollout(false);
    await assert.rejects(approveAdminCampaign({ campaignId: Number(draft.id), adminId: 1 }), /not enabled/);
    await rollout(true);
  });
  await test('carousel shows the checkout discount and hides a false banner', async () => {
    await prisma.restaurants.update({ where: { id: restaurant.id }, data: { active: true, delivery: true } });
    await set(fixed.id, { headline: '₪15 off', claimed_discount_type: 'amount', claimed_discount_value: 15 });
    const zone = Number(restaurant.zone_id);
    const show = async () => (await buildConsumerPromoStudioCarousel({ zoneIds: [zone], coords: null })).banners
      .find((x) => x.campaign_id === Number(fixed.id));
    eq((await show())?.discount?.discounted_price, 85, 'discount');
    await rollout(false);
    eq(await show(), undefined, 'hidden when the discount is off');
    await rollout(true);
  });

  console.log('\nEnd to end');
  await test('submit, approve, order, cancel', async () => {
    await grantManualBonusCredits({ restaurantId: rid, amount: 2, idempotencyKey: `e2e-${Date.now()}`, adminId: 1, note: 'test' });
    await prisma.promo_studio_campaigns.updateMany({ data: { status: 'expired', expires_at: new Date() } });
    const d = await createVendorDraftCampaign({ restaurantId: rid, headline: 'Lunch 25% off', banner_image: 'x.png' });
    await set(BigInt(d.id), { menu_food_id: BigInt(c), banner_source: 'upload', banner_mentions_discount: true });
    await updateDraftCampaignText({ restaurantId: rid, campaignId: d.id, patch: { promo_discount_type: 'percent', promo_discount_value: 25 } });
    await submitVendorCampaign({ restaurantId: rid, campaignId: d.id });
    eq(await quote(c), 40, 'pending');
    await approveAdminCampaign({ campaignId: d.id, adminId: 1 });
    eq(await quote(c), 30, 'approved');
    await endCampaignEarly({ campaignId: d.id, actor: 'vendor', actorId: 1, restaurantId: rid });
    eq(await quote(c), 40, 'cancelled');
  });

  console.log(failures.length ? `\nFAILED ${failures.length}, passed ${passed}` : `\nPASSED ${passed}`);
}

main()
  .catch((e) => { console.error(e); failures.push('setup'); })
  .finally(async () => { await new Promise((r) => setTimeout(r, 1500)); await prisma.$disconnect(); process.exit(failures.length ? 1 : 0); });
