/**
 * PostgreSQL integration — POS terminals + admin list presence.
 */
import assert from 'assert';
import prisma from '../src/config/database';
import { listRestaurantsAdmin } from '../src/utils/admin/restaurants/listRestaurantsAdmin';
import {
  computePosPresenceStatus,
  listPosTerminalsForRestaurantAdmin,
  loadPosTerminalAggregatesByRestaurantIds,
} from '../src/utils/pos/terminal/presence';
import { recordPosTerminalHeartbeat } from '../src/utils/pos/terminal/heartbeat';
import { executePollRecentOrders } from '../src/utils/vendor/order/pollRecentOrders';
import { recordPosOrderAcknowledgement } from '../src/utils/vendor/order/posAcknowledgement';
import { buildPollOrderEventId } from '../src/utils/vendor/order/posPollRecovery';
import { marketplaceFulfillmentPaymentRequestId } from '../src/utils/payment/marketplaceFulfillmentOutbox';

const TERMINAL = `tab-${Date.now()}`;

function assertDevDatabase(): void {
  const url = process.env.DATABASE_URL ?? '';
  if (!url.includes('127.0.0.1') && !url.includes('localhost')) {
    throw new Error('Refusing to run: DATABASE_URL must be localhost dev');
  }
}

async function ensurePosTerminalsTable(): Promise<void> {
  const t = await prisma.$queryRaw<Array<{ relname: string }>>`
    SELECT c.relname FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'pos_terminals'
  `;
  if (!t.length) {
    throw new Error('Missing pos_terminals — run migration 20261212400000_pos_terminals_phase4');
  }
}

async function pickTwoRestaurants(): Promise<{ a: number; b: number; vendorA: number }> {
  const rows = await prisma.restaurants.findMany({
    where: { status: true },
    orderBy: { id: 'asc' },
    take: 2,
    select: { id: true, vendor_id: true, pos_system: true },
  });
  if (rows.length < 2) throw new Error('Need 2 restaurants');
  await prisma.$executeRaw`UPDATE restaurants SET pos_system = TRUE WHERE id = ${rows[0].id}`;
  await prisma.$executeRaw`UPDATE restaurants SET pos_system = TRUE WHERE id = ${rows[1].id}`;
  return {
    a: Number(rows[0].id),
    b: Number(rows[1].id),
    vendorA: Number(rows[0].vendor_id),
  };
}

async function cleanup(restaurantIds: number[], terminalId: string): Promise<void> {
  for (const rid of restaurantIds) {
    await prisma.$executeRaw`
      DELETE FROM pos_terminals
      WHERE restaurant_id = CAST(${String(rid)} AS numeric) AND terminal_id = ${terminalId}
    `;
  }
}

async function testRegistrationAndHeartbeat(): Promise<void> {
  const { a, b, vendorA } = await pickTwoRestaurants();
  await cleanup([a, b], TERMINAL);

  const r1 = await recordPosTerminalHeartbeat({
    restaurantId: a,
    vendorId: vendorA,
    terminalId: TERMINAL,
    appVersion: '1.0.0',
  });
  assert.strictEqual(r1.ok, true);

  await recordPosTerminalHeartbeat({
    restaurantId: a,
    vendorId: vendorA,
    terminalId: TERMINAL,
    appVersion: '1.0.1',
  });
  const rowsA = await prisma.$queryRaw<Array<{ c: bigint }>>`
    SELECT COUNT(*)::bigint AS c FROM pos_terminals
    WHERE restaurant_id = CAST(${String(a)} AS numeric) AND terminal_id = ${TERMINAL}
  `;
  assert.strictEqual(Number(rowsA[0].c), 1);

  await recordPosTerminalHeartbeat({
    restaurantId: b,
    vendorId: vendorA,
    terminalId: TERMINAL,
    appVersion: '1.0.0',
  });
  const rowsBoth = await prisma.$queryRaw<Array<{ c: bigint }>>`
    SELECT COUNT(*)::bigint AS c FROM pos_terminals WHERE terminal_id = ${TERMINAL}
  `;
  assert.ok(Number(rowsBoth[0].c) >= 2, 'multi-storefront: same terminal_id per restaurant');

  await executePollRecentOrders({
    restaurantId: a,
    vendorId: vendorA,
    after_id: 0,
    limit: 5,
    include_unacked: false,
    unacked_after_id: 0,
    terminal_id: TERMINAL,
    app_version: '1.0.2',
  });

  const agg = await loadPosTerminalAggregatesByRestaurantIds([a]);
  const aAgg = agg.get(a)!;
  assert.ok(aAgg.terminal_count >= 1);
  assert.strictEqual(computePosPresenceStatus(true, aAgg), 'online');

  console.log('OK registration, dedupe, multi-storefront, poll heartbeat');
  await cleanup([a, b], TERMINAL);
}

async function testOfflineAndReconnect(): Promise<void> {
  const { a, vendorA } = await pickTwoRestaurants();
  const terminal = `${TERMINAL}-off`;
  await cleanup([a], terminal);

  const prev = process.env.POS_TERMINAL_ONLINE_THRESHOLD_SEC;
  process.env.POS_TERMINAL_ONLINE_THRESHOLD_SEC = '1';

  await recordPosTerminalHeartbeat({
    restaurantId: a,
    vendorId: vendorA,
    terminalId: terminal,
  });
  await new Promise((r) => setTimeout(r, 1200));

  const staleAgg = await loadPosTerminalAggregatesByRestaurantIds([a]);
  assert.strictEqual(computePosPresenceStatus(true, staleAgg.get(a)), 'offline');

  await recordPosTerminalHeartbeat({
    restaurantId: a,
    vendorId: vendorA,
    terminalId: terminal,
  });
  const freshAgg = await loadPosTerminalAggregatesByRestaurantIds([a]);
  assert.strictEqual(computePosPresenceStatus(true, freshAgg.get(a)), 'online');

  if (prev == null) delete process.env.POS_TERMINAL_ONLINE_THRESHOLD_SEC;
  else process.env.POS_TERMINAL_ONLINE_THRESHOLD_SEC = prev;

  console.log('OK offline after threshold + reconnection');
  await cleanup([a], terminal);
}

async function testNotApplicable(): Promise<void> {
  const row = await prisma.restaurants.findFirst({
    where: { status: true },
    select: { id: true },
  });
  if (!row) throw new Error('no restaurant');
  const rid = Number(row.id);
  await prisma.$executeRaw`UPDATE restaurants SET pos_system = FALSE WHERE id = ${row.id}`;
  const agg = await loadPosTerminalAggregatesByRestaurantIds([rid]);
  assert.strictEqual(computePosPresenceStatus(false, agg.get(rid)), 'not_applicable');
  console.log('OK not_applicable for non-POS restaurants');
}

async function testAdminListBatch(): Promise<void> {
  const started = Date.now();
  const result = await listRestaurantsAdmin({ page: 1, limit: 15, vendorApprovedOnly: true });
  const elapsed = Date.now() - started;
  assert.ok(result.data.length > 0);
  assert.ok('pos_status' in result.data[0]);
  assert.ok(elapsed < 15_000, `admin list too slow: ${elapsed}ms`);
  console.log(`OK admin list includes pos fields (${elapsed}ms)`);
}

async function testAckUpdatesLastAckAt(): Promise<void> {
  const { a, vendorA } = await pickTwoRestaurants();
  const terminal = `${TERMINAL}-ack`;
  await cleanup([a], terminal);
  await recordPosTerminalHeartbeat({ restaurantId: a, vendorId: vendorA, terminalId: terminal });

  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' }, select: { id: true } });
  if (!user) throw new Error('no user');
  const now = new Date();
  const inserted = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO orders (
      user_id, restaurant_id, order_amount, restaurant_discount_amount,
      payment_status, order_status, order_type, payment_method,
      is_manual_dispatch, scheduled, schedule_at, pending, created_at, updated_at
    ) VALUES (
      ${Number(user.id)}, ${a}, 25, 0, 'unpaid', 'pending', 'delivery',
      'cash_on_delivery', false, false, ${now}, ${now}, ${now}, ${now}
    )
    RETURNING id
  `;
  const orderId = inserted[0].id;
  const pr = marketplaceFulfillmentPaymentRequestId(orderId);
  await prisma.$executeRaw`
    INSERT INTO order_fulfillment_outbox (
      order_id, payment_request_id, status, pos_delivery_eligible_at, created_at, updated_at
    ) VALUES (
      CAST(${orderId.toString()} AS numeric), ${pr}, 'pending', ${now}, ${now}, ${now}
    )
  `;
  const event_id = buildPollOrderEventId(a, orderId.toString(), { scheduled: false });
  const ack = await recordPosOrderAcknowledgement({
    restaurantId: a,
    vendorId: vendorA,
    orderId,
    event_id,
    source: 'poll',
    terminal_id: terminal,
  });
  assert.ok(ack.ok);
  const row = await prisma.$queryRaw<Array<{ last_ack_at: Date | null }>>`
    SELECT last_ack_at FROM pos_terminals
    WHERE restaurant_id = CAST(${String(a)} AS numeric) AND terminal_id = ${terminal}
  `;
  assert.ok(row[0]?.last_ack_at);
  await prisma.$executeRaw`DELETE FROM order_fulfillment_outbox WHERE order_id = CAST(${orderId.toString()} AS numeric)`;
  await prisma.$executeRaw`DELETE FROM orders WHERE id = ${orderId}`;
  await cleanup([a], terminal);
  console.log('OK pos-ack updates terminal last_ack_at');
}

async function testAdminTerminalEndpoint(): Promise<void> {
  const { a, vendorA } = await pickTwoRestaurants();
  const terminal = `${TERMINAL}-admin`;
  await cleanup([a], terminal);
  await recordPosTerminalHeartbeat({ restaurantId: a, vendorId: vendorA, terminalId: terminal });
  const detail = await listPosTerminalsForRestaurantAdmin(a);
  assert.ok(detail);
  assert.ok(detail!.terminals.some((t) => t.terminal_id === terminal));
  console.log('OK admin terminal detail query');
  await cleanup([a], terminal);
}

async function main(): Promise<void> {
  assertDevDatabase();
  await ensurePosTerminalsTable();
  await testRegistrationAndHeartbeat();
  await testOfflineAndReconnect();
  await testNotApplicable();
  await testAdminListBatch();
  await testAckUpdatesLastAckAt();
  await testAdminTerminalEndpoint();
  console.log('All POS terminal integration tests passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });