/**
 * PostgreSQL integration tests — POS ack + poll recovery (dev DATABASE_URL only).
 * Safe: uses TEST_PREFIX rows and cleans up. Does not call FCM/WhatsApp/Twilio.
 */
import assert from 'assert';
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../src/config/database';
import { marketplaceFulfillmentPaymentRequestId } from '../src/utils/payment/marketplaceFulfillmentOutbox';
import { ensurePosDeliveryEligibleAt } from '../src/utils/payment/fulfillmentChannelDispatch';
import { executePollRecentOrders } from '../src/utils/vendor/order/pollRecentOrders';
import { recordPosOrderAcknowledgement } from '../src/utils/vendor/order/posAcknowledgement';
import { buildPollOrderEventId } from '../src/utils/vendor/order/posPollRecovery';

const TEST_PREFIX = `pos-itest-${Date.now()}`;

function assertDevDatabase(): void {
  const url = process.env.DATABASE_URL ?? '';
  if (!url.includes('127.0.0.1') && !url.includes('localhost')) {
    throw new Error(`Refusing to run: DATABASE_URL must be localhost dev (${url.slice(0, 40)}…)`);
  }
  if (/167\.233\.|prod|production/i.test(url)) {
    throw new Error('Refusing to run against production-like DATABASE_URL');
  }
}

async function ensurePosColumns(): Promise<void> {
  const cols = await prisma.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'order_fulfillment_outbox'
      AND column_name IN ('pos_delivery_eligible_at','pos_acknowledged_at')
  `;
  if (cols.length < 2) {
    throw new Error('Missing POS ack columns — run migration 20261212210000_pos_acknowledgement_phase2');
  }
}

async function pickTwoRestaurants(): Promise<{ a: number; b: number }> {
  const rows = await prisma.restaurants.findMany({
    where: { status: true },
    orderBy: { id: 'asc' },
    take: 2,
    select: { id: true },
  });
  if (rows.length < 2) throw new Error('Need at least 2 restaurants for cross-restaurant test');
  return { a: Number(rows[0].id), b: Number(rows[1].id) };
}

async function insertTestOrder(input: {
  restaurantId: number;
  payment_method: string;
  payment_status: string;
  order_status: string;
  is_manual_dispatch?: boolean;
  scheduled?: boolean;
  schedule_at?: Date | null;
}): Promise<bigint> {
  const now = new Date();
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' }, select: { id: true } });
  if (!user) throw new Error('No users in DB');
  const scheduled = input.scheduled ?? false;
  const scheduleAt = input.schedule_at ?? now;
  const inserted = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO orders (
      user_id, restaurant_id, order_amount, restaurant_discount_amount,
      payment_status, order_status, order_type, payment_method,
      is_manual_dispatch, scheduled, schedule_at, pending, created_at, updated_at
    ) VALUES (
      ${Number(user.id)},
      ${input.restaurantId},
      25,
      0,
      ${input.payment_status},
      ${input.order_status},
      'delivery',
      ${input.payment_method},
      ${input.is_manual_dispatch ?? false},
      ${scheduled},
      ${scheduleAt},
      ${now},
      ${now},
      ${now}
    )
    RETURNING id
  `;
  return inserted[0].id;
}

async function ensureOutbox(
  orderId: bigint,
  paymentRequestId: string,
  opts?: { eligible?: boolean }
): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO order_fulfillment_outbox (order_id, payment_request_id, status, created_at, updated_at)
    VALUES (CAST(${orderId.toString()} AS numeric), ${paymentRequestId}, 'pending', ${now}, ${now})
    ON CONFLICT (order_id) DO NOTHING
  `;
  if (opts?.eligible) {
    await ensurePosDeliveryEligibleAt(orderId.toString(), now);
  }
}

async function cleanupOrders(ids: bigint[]): Promise<void> {
  for (const id of ids) {
    await prisma.$executeRaw`
      DELETE FROM order_fulfillment_outbox WHERE order_id = CAST(${id.toString()} AS numeric)
    `;
    await prisma.$executeRaw`DELETE FROM order_details WHERE order_id = ${Number(id)}`;
    await prisma.$executeRaw`DELETE FROM orders WHERE id = ${id}`;
  }
}

async function testEligibleAtBeforeFcmFailure(): Promise<void> {
  const restaurantId = Number(
    (await prisma.restaurants.findFirst({ where: { status: true }, select: { id: true } }))!.id
  );
  const orderId = await insertTestOrder({
    restaurantId,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
  });
  const pr = marketplaceFulfillmentPaymentRequestId(orderId);
  await ensureOutbox(orderId, pr, { eligible: false });

  await ensurePosDeliveryEligibleAt(orderId.toString());

  const row = await prisma.$queryRaw<
    Array<{ pos_delivery_eligible_at: Date | null; notify_fcm_at: Date | null }>
  >`
    SELECT pos_delivery_eligible_at, notify_fcm_at FROM order_fulfillment_outbox
    WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  assert.ok(row[0]?.pos_delivery_eligible_at, 'eligible_at set on dispatch entry');
  assert.strictEqual(row[0]?.notify_fcm_at, null, 'eligible_at independent of FCM stamp');
  console.log('OK pos_delivery_eligible_at independent of notify_fcm_at');
  await cleanupOrders([orderId]);
}

async function testPollPaymentMethods(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const ids: bigint[] = [];
  for (const spec of [
    { payment_method: 'cash_on_delivery', payment_status: 'unpaid', pr: (id: bigint) => marketplaceFulfillmentPaymentRequestId(id) },
    { payment_method: 'wallet', payment_status: 'paid', pr: (id: bigint) => marketplaceFulfillmentPaymentRequestId(id) },
  ] as const) {
    const orderId = await insertTestOrder({
      restaurantId,
      payment_method: spec.payment_method,
      payment_status: spec.payment_status,
      order_status: 'pending',
    });
    ids.push(orderId);
    await ensureOutbox(orderId, spec.pr(orderId), { eligible: true });
  }

  const hypId = await insertTestOrder({
    restaurantId,
    payment_method: 'digital_payment',
    payment_status: 'paid',
    order_status: 'pending',
  });
  ids.push(hypId);
  const hypPr = randomUUID();
  await ensureOutbox(hypId, hypPr, { eligible: true });

  const unpaidHyp = await insertTestOrder({
    restaurantId,
    payment_method: 'digital_payment',
    payment_status: 'unpaid',
    order_status: 'pending',
  });
  ids.push(unpaidHyp);
  await ensureOutbox(unpaidHyp, randomUUID(), { eligible: true });

  const recovery = await executePollRecentOrders({
    restaurantId,
    after_id: Number(unpaidHyp) - 1,
    limit: 50,
    include_unacked: true,
    unacked_after_id: 0,
  });
  const returned = new Set(recovery.orders.map((o) => o.id));
  const ours = new Set(ids.map((id) => id.toString()));
  for (const id of [ids[0], ids[1], hypId]) {
    assert.ok(returned.has(id.toString()), `expected ${id} in poll`);
    assert.ok(ours.has(id.toString()));
  }
  assert.ok(!returned.has(unpaidHyp.toString()), 'unpaid HYP excluded from poll');
  console.log('OK COD / wallet / paid HYP recovery; unpaid HYP excluded');
  await cleanupOrders(ids);
}

async function testRecoveryIgnoresAfterId(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const oldId = await insertTestOrder({
    restaurantId,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
  });
  await ensureOutbox(oldId, marketplaceFulfillmentPaymentRequestId(oldId), { eligible: true });

  const res = await executePollRecentOrders({
    restaurantId,
    after_id: Number(oldId),
    limit: 20,
    include_unacked: true,
    unacked_after_id: 0,
  });
  assert.ok(
    res.orders.some((o) => o.id === oldId.toString() && o.recovery),
    'unacked old order returned despite after_id at or above it'
  );
  console.log('OK recovery bypasses after_id for unacked orders');
  await cleanupOrders([oldId]);
}

async function testPaginationOver20(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const ids: bigint[] = [];
  for (let i = 0; i < 25; i += 1) {
    const id = await insertTestOrder({
      restaurantId,
      payment_method: 'cash_on_delivery',
      payment_status: 'unpaid',
      order_status: 'pending',
    });
    ids.push(id);
    await ensureOutbox(id, marketplaceFulfillmentPaymentRequestId(id), { eligible: true });
  }

  const page1 = await executePollRecentOrders({
    restaurantId,
    after_id: 0,
    limit: 20,
    include_unacked: true,
    unacked_after_id: 0,
  });
  assert.strictEqual(page1.orders.length, 20);
  assert.strictEqual(page1.unacked_has_more, true);
  assert.ok(page1.next_unacked_after_id != null && page1.next_unacked_after_id > 0);

  const page2 = await executePollRecentOrders({
    restaurantId,
    after_id: 0,
    limit: 20,
    include_unacked: true,
    unacked_after_id: page1.next_unacked_after_id!,
  });
  assert.ok(page2.orders.length >= 5, 'second page returns remaining');
  console.log('OK unacked pagination over 20 orders');
  await cleanupOrders(ids);
}

async function testKeysetPaginationSurvivesAck(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const ids: bigint[] = [];
  for (let i = 0; i < 15; i += 1) {
    const id = await insertTestOrder({
      restaurantId,
      payment_method: 'cash_on_delivery',
      payment_status: 'unpaid',
      order_status: 'pending',
    });
    ids.push(id);
    await ensureOutbox(id, marketplaceFulfillmentPaymentRequestId(id), { eligible: true });
  }

  const page1 = await executePollRecentOrders({
    restaurantId,
    after_id: 0,
    limit: 5,
    include_unacked: true,
    unacked_after_id: 0,
  });
  assert.strictEqual(page1.orders.length, 5);
  const firstRecovery = page1.orders.find((o) => o.recovery);
  assert.ok(firstRecovery, 'page1 includes recovery order');

  const ackTarget = BigInt(firstRecovery!.id);
  await recordPosOrderAcknowledgement({
    restaurantId,
    orderId: ackTarget,
    event_id: buildPollOrderEventId(restaurantId, firstRecovery!.id, { scheduled: false }),
    source: 'poll',
    terminal_id: 'keyset-page',
  });

  const page2 = await executePollRecentOrders({
    restaurantId,
    after_id: 0,
    limit: 50,
    include_unacked: true,
    unacked_after_id: page1.next_unacked_after_id ?? Number(firstRecovery!.id),
  });
  const stillUnacked = page2.orders.filter((o) => o.recovery && !o.pos_acknowledged);
  assert.ok(
    stillUnacked.length >= 9,
    `expected remaining unacked after keyset cursor (got ${stillUnacked.length})`
  );
  assert.ok(
    !stillUnacked.some((o) => o.id === firstRecovery!.id),
    'acknowledged order must not reappear in recovery'
  );
  console.log('OK keyset unacked pagination after mid-page acknowledgement');
  await cleanupOrders(ids);
}

async function testLatestIdCap(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const low = await insertTestOrder({
    restaurantId,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
  });
  const high = await insertTestOrder({
    restaurantId,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
  });
  await ensureOutbox(low, marketplaceFulfillmentPaymentRequestId(low), { eligible: true });
  await ensureOutbox(high, marketplaceFulfillmentPaymentRequestId(high), { eligible: true });

  const res = await executePollRecentOrders({
    restaurantId,
    after_id: Number(low) - 1,
    limit: 1,
    include_unacked: true,
    unacked_after_id: 0,
  });
  assert.strictEqual(res.orders.length, 1);
  assert.ok(
    res.latest_id < Number(high),
    `latest_id must not advance to undelivered incremental high id (got ${res.latest_id}, high=${high})`
  );
  const returnedIncremental = res.orders.filter((o) => !o.recovery);
  if (returnedIncremental.length) {
    assert.ok(res.latest_id >= Number(returnedIncremental[returnedIncremental.length - 1].id));
  }
  console.log('OK latest_id capped to returned incremental orders');
  await cleanupOrders([low, high]);
}

async function testConcurrentAndDuplicateAck(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const orderId = await insertTestOrder({
    restaurantId,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
  });
  await ensureOutbox(orderId, marketplaceFulfillmentPaymentRequestId(orderId), { eligible: true });
  const event_id = buildPollOrderEventId(restaurantId, orderId.toString(), { scheduled: false });

  const results = await Promise.all(
    Array.from({ length: 8 }, () =>
      recordPosOrderAcknowledgement({
        restaurantId,
        orderId,
        event_id,
        source: 'poll',
        terminal_id: 't-concurrent',
      })
    )
  );
  const ok = results.filter((r) => r.ok);
  assert.strictEqual(ok.length, 8);
  assert.strictEqual(ok.filter((r) => r.first_ack).length, 1);

  const dup = await recordPosOrderAcknowledgement({
    restaurantId,
    orderId,
    event_id,
    source: 'poll',
    terminal_id: 't-concurrent',
  });
  assert.strictEqual(dup.ok && !dup.first_ack, true);

  await prisma.orders.update({
    where: { id: orderId },
    data: { order_status: 'processing', updated_at: new Date() },
  });
  const afterStatus = await recordPosOrderAcknowledgement({
    restaurantId,
    orderId,
    event_id,
    source: 'poll',
    terminal_id: 't-concurrent',
  });
  assert.strictEqual(afterStatus.ok && !afterStatus.first_ack, true, 'idempotent after status change');
  console.log('OK concurrent + duplicate ack; idempotent after status change');
  await cleanupOrders([orderId]);
}

async function testCrossRestaurant(): Promise<void> {
  const { a, b } = await pickTwoRestaurants();
  const orderId = await insertTestOrder({
    restaurantId: a,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
  });
  await ensureOutbox(orderId, marketplaceFulfillmentPaymentRequestId(orderId), { eligible: true });
  const event_id = buildPollOrderEventId(a, orderId.toString(), { scheduled: false });
  const denied = await recordPosOrderAcknowledgement({
    restaurantId: b,
    orderId,
    event_id,
    source: 'poll',
    terminal_id: 'x',
  });
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.code, 'order_not_found');
  console.log('OK cross-restaurant ack denied');
  await cleanupOrders([orderId]);
}

async function testManualDispatchAndScheduled(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const manualId = await insertTestOrder({
    restaurantId,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
    is_manual_dispatch: true,
  });
  await ensureOutbox(manualId, marketplaceFulfillmentPaymentRequestId(manualId), { eligible: true });

  const near = new Date(Date.now() + 30 * 60_000);
  const schedNear = await insertTestOrder({
    restaurantId,
    payment_method: 'cash_on_delivery',
    payment_status: 'unpaid',
    order_status: 'pending',
    scheduled: true,
    schedule_at: near,
  });
  await ensureOutbox(schedNear, marketplaceFulfillmentPaymentRequestId(schedNear), { eligible: true });

  const res = await executePollRecentOrders({
    restaurantId,
    after_id: 0,
    limit: 100,
    include_unacked: true,
    unacked_after_id: 0,
  });
  const ids = new Set(res.orders.map((o) => o.id));
  assert.ok(ids.has(manualId.toString()), 'manual dispatch in recovery');
  assert.ok(ids.has(schedNear.toString()), 'near scheduled in recovery');
  console.log('OK manual dispatch + near scheduled recovery');
  await cleanupOrders([manualId, schedNear]);
}

async function testLegacyPollShape(): Promise<void> {
  const { a: restaurantId } = await pickTwoRestaurants();
  const res = await executePollRecentOrders({
    restaurantId,
    after_id: 0,
    limit: 20,
    include_unacked: false,
    unacked_after_id: 0,
  });
  assert.ok('latest_id' in res);
  assert.ok(!('unacked_has_more' in res) || res.unacked_has_more === undefined);
  console.log('OK legacy poll response shape (no unacked meta)');
}

async function main(): Promise<void> {
  assertDevDatabase();
  console.log(`[${TEST_PREFIX}] dev integration on ${process.env.DATABASE_URL?.split('@')[1] ?? 'db'}`);
  await ensurePosColumns();
  await testEligibleAtBeforeFcmFailure();
  await testPollPaymentMethods();
  await testRecoveryIgnoresAfterId();
  await testPaginationOver20();
  await testKeysetPaginationSurvivesAck();
  await testLatestIdCap();
  await testConcurrentAndDuplicateAck();
  await testCrossRestaurant();
  await testManualDispatchAndScheduled();
  await testLegacyPollShape();
  console.log('All POS ack/poll integration tests passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });