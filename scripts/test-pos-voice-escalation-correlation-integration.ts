/**
 * POS voice escalation — Twilio callback correlation (mocked HTTP; no real calls).
 */
import assert from 'assert';
import { createHmac } from 'crypto';
import prisma from '../src/config/database';
import { marketplaceFulfillmentPaymentRequestId } from '../src/utils/payment/marketplaceFulfillmentOutbox';
import {
  applyVoiceStatusCallback,
  claimDueEscalationDeliveries,
  enqueueEscalationDelivery,
  processEscalationDelivery,
  recoverVoiceDeliveryFromCallback,
  releaseStaleVoiceDialingAttempts,
  type EscalationDeliveryRow,
} from '../src/utils/pos/escalation/deliveries';
import {
  buildVoiceCallbackToken,
  buildVoiceStatusCallbackUrl,
} from '../src/utils/pos/escalation/voiceCallback';
import { setTwilioVoiceFetchForTests } from '../src/utils/twilio/voice';
import { validateTwilioSignature } from '../src/utils/whatsapp/signature';

const TEST_PREFIX = `voice-corr-${Date.now()}`;

function assertDevDatabase(): void {
  const url = process.env.DATABASE_URL ?? '';
  if (!url.includes('127.0.0.1') && !url.includes('localhost')) {
    throw new Error('Refusing to run: DATABASE_URL must be localhost dev');
  }
}

async function ensureVoiceCorrelationColumns(): Promise<void> {
  const cols = await prisma.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'pos_escalation_deliveries'
      AND column_name IN ('voice_attempt_seq', 'voice_callback_token')
  `;
  if (cols.length < 2) {
    throw new Error('Run migration 20261212500000_pos_voice_callback_correlation');
  }
}

async function pickPosRestaurant(): Promise<number> {
  const row = await prisma.restaurants.findFirst({
    where: { status: true, pos_system: true },
    select: { id: true },
  });
  if (row) return Number(row.id);
  const any = await prisma.restaurants.findFirst({ where: { status: true }, select: { id: true } });
  if (!any) throw new Error('No restaurants');
  await prisma.$executeRaw`UPDATE restaurants SET pos_system = TRUE WHERE id = ${any.id}`;
  return Number(any.id);
}

async function insertOrder(restaurantId: number): Promise<bigint> {
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' }, select: { id: true } });
  if (!user) throw new Error('no user');
  const now = new Date();
  const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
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
  return rows[0].id;
}

async function ensureEligible(orderId: bigint): Promise<void> {
  const now = new Date();
  const eligible = new Date(Date.now() - 120_000);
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
      updated_at = EXCLUDED.updated_at
  `;
}

async function cleanup(orderId: bigint): Promise<void> {
  await prisma.$executeRaw`
    DELETE FROM pos_escalation_deliveries WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await prisma.$executeRaw`
    DELETE FROM order_fulfillment_outbox WHERE order_id = CAST(${orderId.toString()} AS numeric)
  `;
  await prisma.$executeRaw`DELETE FROM orders WHERE id = ${orderId}`;
}

function enableEnv(): void {
  process.env.POS_ESCALATION_ENABLED = '1';
  process.env.POS_ESCALATION_VOICE_ENABLED = '1';
  process.env.POS_ESCALATION_WHATSAPP_ENABLED = '0';
  process.env.TWILIO_ACCOUNT_SID = 'AC_voice_test';
  process.env.TWILIO_AUTH_TOKEN = 'voice_test_secret';
  process.env.TWILIO_VOICE_FROM = '+15550001111';
  process.env.TWILIO_VOICE_STATUS_CALLBACK_URL = 'https://api.test/webhooks/twilio/voice/status';
}

async function enqueueAndClaimVoice(
  orderId: bigint,
  restaurantId: number
): Promise<EscalationDeliveryRow> {
  await enqueueEscalationDelivery({
    orderId: orderId.toString(),
    restaurantId,
    channel: 'voice',
    recipientE164: '+15552223333',
    locale: 'en',
  });
  const [row] = await claimDueEscalationDeliveries(1);
  assert.ok(row);
  return row;
}

async function test1_successfulCallCreation(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertOrder(restaurantId);
  await ensureEligible(orderId);
  let sawCallbackUrl = false;
  setTwilioVoiceFetchForTests(async (_url, init) => {
    const body = String(init?.body ?? '');
    const params = new URLSearchParams(body);
    const cb = params.get('StatusCallback') ?? '';
    sawCallbackUrl =
      cb.includes('delivery_id=') && cb.includes('attempt=') && cb.includes('token=');
    return new Response(JSON.stringify({ sid: `CA_ok_${TEST_PREFIX}`, status: 'queued' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const claimed = await enqueueAndClaimVoice(orderId, restaurantId);
  await processEscalationDelivery(claimed);
  const row = await prisma.$queryRaw<Array<{ status: string; twilio_sid: string | null }>>`
    SELECT status, twilio_sid FROM pos_escalation_deliveries WHERE id = CAST(${claimed.id} AS bigint)
  `;
  assert.strictEqual(row[0]?.status, 'sent');
  assert.ok(row[0]?.twilio_sid?.startsWith('CA_'));
  assert.ok(sawCallbackUrl);
  assert.ok(
    buildVoiceStatusCallbackUrl(claimed.id, claimed.attempt_count)?.includes(
      `delivery_id=${claimed.id}`
    )
  );
  console.log('OK (1) successful call creation with correlated callback URL');
  await cleanup(orderId);
}

async function test2_httpLostCallbackRecoversSid(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertOrder(restaurantId);
  await ensureEligible(orderId);
  setTwilioVoiceFetchForTests(async () => {
    throw new Error('client_timeout');
  });
  const claimed = await enqueueAndClaimVoice(orderId, restaurantId);
  await processEscalationDelivery(claimed);
  const mid = await prisma.$queryRaw<
    Array<{ status: string; twilio_sid: string | null; voice_attempt_seq: number | null; voice_callback_token: string | null }>
  >`
    SELECT status, twilio_sid, voice_attempt_seq, voice_callback_token
    FROM pos_escalation_deliveries WHERE id = CAST(${claimed.id} AS bigint)
  `;
  assert.strictEqual(mid[0]?.status, 'reconciliation_required');
  assert.strictEqual(mid[0]?.twilio_sid, null);

  const ok = await recoverVoiceDeliveryFromCallback({
    deliveryId: claimed.id,
    attemptSeq: mid[0]!.voice_attempt_seq!,
    token: mid[0]!.voice_callback_token!,
    callSid: `CA_lost_http_${TEST_PREFIX}`,
    callStatus: 'ringing',
  });
  assert.ok(ok);
  const after = await prisma.$queryRaw<Array<{ status: string; twilio_sid: string }>>`
    SELECT status, twilio_sid FROM pos_escalation_deliveries WHERE id = CAST(${claimed.id} AS bigint)
  `;
  assert.strictEqual(after[0]?.status, 'sent');
  assert.ok(after[0]?.twilio_sid.startsWith('CA_lost'));

  const [reclaim] = await claimDueEscalationDeliveries(3);
  assert.ok(!reclaim || reclaim.id !== claimed.id, 'must not blind retry voice dial');
  console.log('OK (2) HTTP lost + callback SID recovery, no blind retry');
  console.log('OK (4) callback recovers missing Call SID (same path as test 2)');
  await cleanup(orderId);
}

async function test3_callbackBeforeApiResponse(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertOrder(restaurantId);
  await ensureEligible(orderId);
  const claimed = await enqueueAndClaimVoice(orderId, restaurantId);
  const attempt = claimed.attempt_count;
  const token = buildVoiceCallbackToken(claimed.id, attempt)!;
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = 'dialing', voice_attempt_seq = ${attempt}, voice_callback_token = ${token}
    WHERE id = CAST(${claimed.id} AS bigint)
  `;
  await recoverVoiceDeliveryFromCallback({
    deliveryId: claimed.id,
    attemptSeq: attempt,
    token,
    callSid: `CA_early_${TEST_PREFIX}`,
    callStatus: 'initiated',
  });
  setTwilioVoiceFetchForTests(async () => {
    return new Response(JSON.stringify({ sid: `CA_early_${TEST_PREFIX}`, status: 'queued' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  await processEscalationDelivery({
    ...claimed,
    status: 'dialing',
    twilio_sid: `CA_early_${TEST_PREFIX}`,
    attempt_count: attempt,
  });
  const row = await prisma.$queryRaw<Array<{ twilio_sid: string; status: string }>>`
    SELECT twilio_sid, status FROM pos_escalation_deliveries WHERE id = CAST(${claimed.id} AS bigint)
  `;
  assert.strictEqual(row[0]?.twilio_sid, `CA_early_${TEST_PREFIX}`);
  assert.strictEqual(row[0]?.status, 'sent');
  console.log('OK (3) callback before API response — single SID preserved');
  await cleanup(orderId);
}

async function test5_noCallbackAfterTimeoutStaysReconciliation(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertOrder(restaurantId);
  await ensureEligible(orderId);
  setTwilioVoiceFetchForTests(async () => {
    return new Response('gateway', { status: 504 });
  });
  const claimed = await enqueueAndClaimVoice(orderId, restaurantId);
  await processEscalationDelivery(claimed);
  const stuck = await prisma.$queryRaw<Array<{ status: string; next_attempt_at: Date | null }>>`
    SELECT status, next_attempt_at FROM pos_escalation_deliveries WHERE id = CAST(${claimed.id} AS bigint)
  `;
  assert.strictEqual(stuck[0]?.status, 'reconciliation_required');
  assert.strictEqual(stuck[0]?.next_attempt_at, null);
  console.log('OK (5) no callback after ambiguous timeout — reconciliation_required');
  await cleanup(orderId);
}

async function test6_explicitRetryableFailure(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertOrder(restaurantId);
  await ensureEligible(orderId);
  setTwilioVoiceFetchForTests(async () => {
    return new Response(JSON.stringify({ code: 21211, message: 'Invalid To' }), { status: 400 });
  });
  const claimed = await enqueueAndClaimVoice(orderId, restaurantId);
  await processEscalationDelivery(claimed);
  const failed = await prisma.$queryRaw<Array<{ status: string; next_attempt_at: Date | null }>>`
    SELECT status, next_attempt_at FROM pos_escalation_deliveries WHERE id = CAST(${claimed.id} AS bigint)
  `;
  assert.strictEqual(failed[0]?.status, 'failed');
  assert.ok(failed[0]?.next_attempt_at);
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET next_attempt_at = NOW() - INTERVAL '1 second', claim_owner = NULL, claim_until = NULL
    WHERE id = CAST(${claimed.id} AS bigint)
  `;
  setTwilioVoiceFetchForTests(async () => {
    return new Response(JSON.stringify({ sid: `CA_retry_${TEST_PREFIX}`, status: 'queued' }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  const [retry] = await claimDueEscalationDeliveries(1);
  assert.ok(retry);
  await processEscalationDelivery(retry);
  console.log('OK (6) explicit 400 failure retryable via failed status');
  await cleanup(orderId);
}

async function test7_concurrentWorkersAndRestart(): Promise<void> {
  const restaurantId = await pickPosRestaurant();
  const orderId = await insertOrder(restaurantId);
  await ensureEligible(orderId);
  await enqueueEscalationDelivery({
    orderId: orderId.toString(),
    restaurantId,
    channel: 'voice',
    recipientE164: '+15553334444',
    locale: 'en',
  });
  const [a, b] = await Promise.all([claimDueEscalationDeliveries(2), claimDueEscalationDeliveries(2)]);
  const ids = new Set([...a, ...b].map((r) => r.id));
  assert.ok(ids.size <= 1, 'single delivery must not be double-claimed');

  assert.strictEqual(ids.size, 1);
  const deliveryId = [...ids][0]!;
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = 'dialing', claim_until = NOW() - INTERVAL '2 minutes', twilio_sid = NULL
    WHERE id = CAST(${deliveryId} AS bigint)
  `;
  await releaseStaleVoiceDialingAttempts();
  const stale = await prisma.$queryRaw<Array<{ status: string }>>`
    SELECT status FROM pos_escalation_deliveries WHERE id = CAST(${deliveryId} AS bigint)
  `;
  assert.strictEqual(stale[0]?.status, 'reconciliation_required');
  console.log('OK (7) concurrent claims + stale dialing after restart');
  await cleanup(orderId);
}

function test8_invalidCallbackSignature(): void {
  process.env.TWILIO_AUTH_TOKEN = 'sig_secret';
  const url = 'https://api.test/webhooks/twilio/voice/status?delivery_id=9&attempt=1&token=bad';
  const params = { CallSid: 'CA_x', CallStatus: 'completed' };
  const data =
    url +
    Object.keys(params)
      .sort()
      .map((k) => k + params[k as keyof typeof params])
      .join('');
  const goodSig = createHmac('sha1', 'sig_secret').update(data).digest('base64');
  assert.strictEqual(validateTwilioSignature(goodSig, url, params), true);
  assert.strictEqual(validateTwilioSignature('invalid', url, params), false);
  console.log('OK (8) invalid Twilio callback signature rejected');
}

async function main(): Promise<void> {
  assertDevDatabase();
  enableEnv();
  await ensureVoiceCorrelationColumns();
  await test1_successfulCallCreation();
  await test2_httpLostCallbackRecoversSid();
  await test3_callbackBeforeApiResponse();
  await test5_noCallbackAfterTimeoutStaysReconciliation();
  await test6_explicitRetryableFailure();
  await test7_concurrentWorkersAndRestart();
  test8_invalidCallbackSignature();
  setTwilioVoiceFetchForTests(null);
  console.log('All voice escalation correlation integration tests passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });