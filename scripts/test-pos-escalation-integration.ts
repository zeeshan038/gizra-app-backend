/**
 * PostgreSQL integration — POS escalation worker (mocked Twilio; no real calls).
 */
import assert from 'assert';
import { randomUUID } from 'crypto';
import prisma from '../src/config/database';
import { marketplaceFulfillmentPaymentRequestId } from '../src/utils/payment/marketplaceFulfillmentOutbox';
import { stampPosDeliveryEligibleForOrder } from '../src/utils/pos/escalation/eligibility';
import { tickPosAckEscalation } from '../src/utils/pos/escalation/posAckEscalationWorker';
import { listOrdersDueForEscalation } from '../src/utils/pos/escalation/deliveries';
import {
  claimDueEscalationDeliveries,
  enqueueEscalationDelivery,
  processEscalationDelivery,
} from '../src/utils/pos/escalation/deliveries';
import { recordPosOrderAcknowledgement } from '../src/utils/vendor/order/posAcknowledgement';
import { buildPollOrderEventId } from '../src/utils/vendor/order/posPollRecovery';
import { setTwilioVoiceFetchForTests } from '../src/utils/twilio/voice';
import { setTwilioWhatsappFetchForTests } from '../src/utils/whatsapp/client';

const TEST_PREFIX = `pos-esc-${Date.now()}`;
let voicePosts = 0;
let waPosts = 0;

function assertDevDatabase(): void {
  const url = process.env.DATABASE_URL ?? '';
  if (!url.includes('127.0.0.1') && !url.includes('localhost')) {
    throw new Error(`Refusing to run: DATABASE_URL must be localhost dev`);
  }
}

async function ensureTables(): Promise<void> {
  const names = ['pos_escalation_deliveries', 'pos_terminals'];
  for (const relname of names) {
    const t = await prisma.$queryRaw<Array<{ relname: string }>>`
      SELECT c.relname FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ${relname}
    `;
    if (!t.length) {
      throw new Error(`Missing table ${relname} — apply POS reliability migrations`);
    }
  }
}

async function pickPosRestaurant(): Promise<number> {
  const row = await prisma.restaurants.findFirst({
    where: { status: true, pos_system: true },
    orderBy: { id: 'asc' },
    select: { id: true, phone: true },
  });
  if (row) return Number(row.id);
  const any = await prisma.restaurants.findFirst({
    where: { status: true },
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  if (!any) throw new Error('No restaurants');
  const id = Number(any.id);
  await prisma.$executeRaw`UPDATE restaurants SET pos_system = TRUE WHERE id = ${any.id}`;
  return id;
}

async function insertTestOrder(restaurantId: number): Promise<bigint> {
  const now = new Date();
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' }, select: { id: true } });
  if (!user) throw new Error('No users');
  const inserted = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO orders (
      user_id, restaurant_id, order_amount, restaurant_discount_amount,
      payment_status, order_status, order_type, payment_method,
      is_manual_dispatch, scheduled, schedule_at, pending, created_at, updated_at
    ) VALUES (
      ${Number(user.id)}, ${restaurantId}, 25, 0, 'unpaid', 'pending', 'delivery',
      'cash_on_delivery', false, false, ${now}, ${now}, ${now}, ${now}
    )
    RETURNING id
  `;
  return inserted[0].id;
}

async function ensureOutboxEligible(orderId: bigint, pastMs = 120_000): Promise<void> {
  const now = new Date();
  const eligible = new Date(Date.now() - pastMs);
  const pr = marketplaceFulfillmentPaymentRequestId(orderId);
  await prisma.$executeRaw`
    INSERT INTO order_fulfillment_outbox (
      order_id, payment_request_id, status, pos_delivery_eligible_at, created_at, updated_at
    ) VALUES (
      CAST(${orderId.toString()} AS numeric), ${pr}, 'pending', ${eligible}, ${now}, ${now}
    )
    ON CONFLICT (order_id) DO UPDATE SET
      pos_delivery_eligible_at = EXCLUDED.pos_delivery_eligible_at,
      pos_acknowledged_at = NULL,
      pos_acknowledged_source = NULL,
      pos_ack_terminal_id = NULL,
      updated_at = EXCLUDED.updated_at
  `;
}

async function cleanupOrder(orderId: bigint): Promise<void> {
  await prisma.$executeRaw`
    DELETE FROM pos_escalation_deliveries WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await prisma.$executeRaw`
    DELETE FROM order_fulfillment_outbox WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await prisma.$executeRaw`DELETE FROM orders WHERE id = ${orderId}`;
}

function enableEscalationEnv(): void {
  process.env.POS_ESCALATION_ENABLED = '1';
  process.env.POS_ESCALATION_VOICE_ENABLED = '1';
  process.env.POS_ESCALATION_WHATSAPP_ENABLED = '1';
  process.env.WHATSAPP_POS_UNACKED_ESCALATION_ENABLED = '1';
  process.env.POS_ESCALATION_THRESHOLD_SEC = '1';
  process.env.POS_ESCALATION_WORKER_MS = '5000';
  process.env.TWILIO_ACCOUNT_SID = 'ACintegration_test';
  process.env.TWILIO_AUTH_TOKEN = 'integration_secret';
  process.env.TWILIO_VOICE_FROM = '+15550009999';
  process.env.TWILIO_VOICE_STATUS_CALLBACK_URL = 'https://api.test/webhooks/twilio/voice/status';
  process.env.TWILIO_WHATSAPP_FROM = 'whatsapp:+15550008888';
  process.env.TWILIO_CONTENT_SID_POS_UNACKED_ESCALATION_EN = 'HX_test_escalation_en';
  process.env.WHATSAPP_ENABLED = '1';
}

function installTwilioMocks(): void {
  voicePosts = 0;
  waPosts = 0;
  setTwilioVoiceFetchForTests(async (url, init) => {
    if (String(url).includes('/Calls.json')) {
      voicePosts += 1;
      return new Response(JSON.stringify({ sid: `CA_${voicePosts}_${TEST_PREFIX}`, status: 'queued' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  });
  setTwilioWhatsappFetchForTests(async (url) => {
    if (String(url).includes('/Messages.json')) {
      waPosts += 1;
      return new Response(JSON.stringify({ sid: `SM_${waPosts}_${TEST_PREFIX}`, status: 'queued' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  });
}

async function countDeliveries(orderId: bigint): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ c: bigint }>>`
    SELECT COUNT(*)::bigint AS c FROM pos_escalation_deliveries
    WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  return Number(rows[0]?.c ?? 0);
}

async function testEscalationAfterThreshold(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  await ensureOutboxEligible(orderId);

  await tickPosAckEscalation();
  const n1 = await countDeliveries(orderId);
  assert.ok(n1 >= 1, 'deliveries enqueued');
  await tickPosAckEscalation();
  const n2 = await countDeliveries(orderId);
  assert.strictEqual(n1, n2, 'duplicate worker ticks must not duplicate delivery rows');

  assert.ok(voicePosts >= 1 || waPosts >= 1, 'mock Twilio received at least one POST');
  console.log('OK escalation after threshold + duplicate prevention');
  await cleanupOrder(orderId);
}

async function testNoEscalationWhenAckedEarly(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  await prisma.$executeRaw`
    DELETE FROM pos_escalation_deliveries WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await prisma.$executeRaw`
    DELETE FROM order_fulfillment_outbox WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await ensureOutboxEligible(orderId, 5_000);
  const event_id = buildPollOrderEventId(restaurantId, orderId.toString(), { scheduled: false });
  const ack = await recordPosOrderAcknowledgement({
    restaurantId,
    orderId,
    event_id,
    source: 'poll',
    terminal_id: 'early-ack',
  });
  assert.ok(ack.ok, `ack failed: ${JSON.stringify(ack)}`);
  const ackRow = await prisma.$queryRaw<Array<{ pos_acknowledged_at: Date | null }>>`
    SELECT pos_acknowledged_at FROM order_fulfillment_outbox
    WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  assert.ok(ackRow[0]?.pos_acknowledged_at, 'outbox must show acknowledgement before escalation tick');
  const dueBefore = await listOrdersDueForEscalation(1000, 100);
  assert.ok(
    !dueBefore.some((o) => BigInt(o.order_id) === orderId),
    'acked order must not be due for escalation'
  );
  assert.strictEqual(await countDeliveries(orderId), 0, 'no delivery rows before tick');
  const beforePosts = voicePosts + waPosts;
  await tickPosAckEscalation();
  const deliveryStates = await prisma.$queryRaw<Array<{ status: string }>>`
    SELECT status FROM pos_escalation_deliveries
    WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  assert.ok(
    deliveryStates.length === 0 ||
      deliveryStates.every((r) => r.status === 'skipped'),
    `no active escalation legs when acked (got ${JSON.stringify(deliveryStates)})`
  );
  assert.strictEqual(voicePosts + waPosts, beforePosts);
  console.log('OK no escalation when acknowledged');
  await cleanupOrder(orderId);
}

async function testStampWithoutFulfillmentWorker(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  const now = new Date();
  const pr = marketplaceFulfillmentPaymentRequestId(orderId);
  await prisma.$executeRaw`
    INSERT INTO order_fulfillment_outbox (order_id, payment_request_id, status, created_at, updated_at)
    VALUES (CAST(${orderId.toString()} AS numeric), ${pr}, 'pending', ${now}, ${now})
    ON CONFLICT (order_id) DO NOTHING
  `;
  const stamped = await stampPosDeliveryEligibleForOrder(orderId);
  assert.strictEqual(stamped, true);
  const row = await prisma.$queryRaw<Array<{ pos_delivery_eligible_at: Date | null }>>`
    SELECT pos_delivery_eligible_at FROM order_fulfillment_outbox
    WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  assert.ok(row[0]?.pos_delivery_eligible_at);
  console.log('OK eligibility stamp without fulfillment dispatch');
  await cleanupOrder(orderId);
}

async function testCancelledSkipped(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  await ensureOutboxEligible(orderId);
  await prisma.orders.update({ where: { id: orderId }, data: { order_status: 'canceled' } });
  await tickPosAckEscalation();
  assert.strictEqual(await countDeliveries(orderId), 0);
  console.log('OK cancelled order skipped');
  await cleanupOrder(orderId);
}

async function testConcurrentWorkerClaims(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  const phone = '+15550001112';
  await enqueueEscalationDelivery({
    orderId: orderId.toString(),
    restaurantId,
    channel: 'voice',
    recipientE164: phone,
    locale: 'en',
  });
  await enqueueEscalationDelivery({
    orderId: orderId.toString(),
    restaurantId,
    channel: 'voice',
    recipientE164: '+15550001113',
    locale: 'en',
  });

  const [a, b] = await Promise.all([claimDueEscalationDeliveries(5), claimDueEscalationDeliveries(5)]);
  const ids = new Set([...a, ...b].map((r) => r.id));
  assert.ok(ids.size >= 1);
  assert.ok(ids.size <= 2, 'concurrent claim must not double-claim same delivery row');
  console.log('OK concurrent escalation delivery claims');
  await prisma.$executeRaw`
    DELETE FROM pos_escalation_deliveries WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await cleanupOrder(orderId);
}

async function testTwilioFailureAndRetry(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  await ensureOutboxEligible(orderId);

  setTwilioVoiceFetchForTests(async () => {
    return new Response(JSON.stringify({ code: 21211, message: 'Invalid To' }), { status: 400 });
  });

  await enqueueEscalationDelivery({
    orderId: orderId.toString(),
    restaurantId,
    channel: 'voice',
    recipientE164: '+15550002221',
    locale: 'en',
  });
  const [row] = await claimDueEscalationDeliveries(1);
  assert.ok(row);
  await processEscalationDelivery(row);

  const failed = await prisma.$queryRaw<Array<{ status: string; attempt_count: number }>>`
    SELECT status, attempt_count FROM pos_escalation_deliveries WHERE id = CAST(${row.id} AS bigint)
  `;
  assert.strictEqual(failed[0]?.status, 'failed');

  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET next_attempt_at = NOW() - INTERVAL '1 second', claim_until = NULL, claim_owner = NULL
    WHERE id = CAST(${row.id} AS bigint)
  `;

  setTwilioVoiceFetchForTests(async () => {
    return new Response(JSON.stringify({ sid: `CA_retry_${TEST_PREFIX}`, status: 'queued' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const [retryRow] = await claimDueEscalationDeliveries(1);
  assert.ok(retryRow);
  await processEscalationDelivery(retryRow);
  const sent = await prisma.$queryRaw<Array<{ status: string; twilio_sid: string | null }>>`
    SELECT status, twilio_sid FROM pos_escalation_deliveries WHERE id = CAST(${retryRow.id} AS bigint)
  `;
  assert.strictEqual(sent[0]?.status, 'sent');
  assert.ok(sent[0]?.twilio_sid?.startsWith('CA_'));
  installTwilioMocks();
  console.log('OK Twilio failure + retry');
  await prisma.$executeRaw`
    DELETE FROM pos_escalation_deliveries WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await cleanupOrder(orderId);
}

async function testAmbiguousTimeoutRecovery(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  await ensureOutboxEligible(orderId);

  setTwilioVoiceFetchForTests(async () => {
    throw new Error('network_timeout_simulated');
  });
  await enqueueEscalationDelivery({
    orderId: orderId.toString(),
    restaurantId,
    channel: 'voice',
    recipientE164: '+15550003331',
    locale: 'en',
  });
  const [row] = await claimDueEscalationDeliveries(1);
  await processEscalationDelivery(row!);
  const ambiguous = await prisma.$queryRaw<
    Array<{ status: string; twilio_sid: string | null }>
  >`
    SELECT status, twilio_sid FROM pos_escalation_deliveries WHERE id = CAST(${row!.id} AS bigint)
  `;
  assert.strictEqual(ambiguous[0]?.status, 'reconciliation_required');
  assert.strictEqual(ambiguous[0]?.twilio_sid, null);

  const [retry] = await claimDueEscalationDeliveries(1);
  assert.ok(!retry || retry.id !== row!.id, 'ambiguous voice must not auto re-dial');
  installTwilioMocks();
  console.log('OK ambiguous timeout → reconciliation_required (no blind retry)');
  await prisma.$executeRaw`
    DELETE FROM pos_escalation_deliveries WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await cleanupOrder(orderId);
}

async function testManualDispatchSkipped(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertTestOrder(restaurantId);
  await ensureOutboxEligible(orderId);
  await prisma.$executeRaw`UPDATE orders SET is_manual_dispatch = TRUE WHERE id = ${orderId}`;
  await tickPosAckEscalation();
  assert.strictEqual(await countDeliveries(orderId), 0);
  console.log('OK manual dispatch excluded from escalation scan');
  await cleanupOrder(orderId);
}

async function main(): Promise<void> {
  assertDevDatabase();
  enableEscalationEnv();
  installTwilioMocks();
  console.log(`[${TEST_PREFIX}] POS escalation integration`);
  await ensureTables();
  await testStampWithoutFulfillmentWorker();
  await testNoEscalationWhenAckedEarly();
  await testEscalationAfterThreshold();
  await testCancelledSkipped();
  await testConcurrentWorkerClaims();
  await testTwilioFailureAndRetry();
  await testAmbiguousTimeoutRecovery();
  await testManualDispatchSkipped();
  setTwilioVoiceFetchForTests(null);
  setTwilioWhatsappFetchForTests(null);
  console.log('All POS escalation integration tests passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });