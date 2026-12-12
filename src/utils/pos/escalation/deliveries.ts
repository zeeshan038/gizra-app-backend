import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import {
  isPosEscalationVoiceEnabled,
  isPosEscalationWhatsappEnabled,
  posEscalationMaxAttempts,
} from './config';
import { posEscalationIdempotencyKey } from './eligibility';
import { placePosEscalationVoiceCall } from '../../twilio/voice';
import { dispatchPosEscalationWhatsapp } from './whatsappEscalation';
import { revalidateOrderForEscalationSend } from './revalidate';
import {
  buildVoiceCallbackToken,
  buildVoiceStatusCallbackUrl,
  verifyVoiceCallbackToken,
} from './voiceCallback';

export type EscalationChannel = 'voice' | 'whatsapp';

export type EscalationDeliveryRow = {
  id: string;
  order_id: string;
  restaurant_id: string;
  channel: EscalationChannel;
  recipient_e164: string;
  locale: string;
  idempotency_key: string;
  status: string;
  twilio_sid: string | null;
  attempt_count: number;
};

function claimOwner(): string {
  const host = process.env.HOSTNAME ?? 'local';
  return `${host}:${process.pid}:${randomUUID()}`;
}

export async function enqueueEscalationDelivery(input: {
  orderId: string;
  restaurantId: number;
  channel: EscalationChannel;
  recipientE164: string;
  locale: 'he' | 'en';
}): Promise<{ enqueued: boolean; reason?: string }> {
  if (input.channel === 'voice' && !isPosEscalationVoiceEnabled()) {
    return { enqueued: false, reason: 'voice_disabled' };
  }
  if (input.channel === 'whatsapp' && !isPosEscalationWhatsappEnabled()) {
    return { enqueued: false, reason: 'whatsapp_disabled' };
  }

  const key = posEscalationIdempotencyKey(input.channel, input.orderId, input.recipientE164);
  const now = new Date();
  try {
    await prisma.$executeRaw`
      INSERT INTO pos_escalation_deliveries (
        order_id, restaurant_id, channel, recipient_e164, locale,
        idempotency_key, status, created_at, updated_at
      ) VALUES (
        CAST(${input.orderId} AS numeric),
        CAST(${String(input.restaurantId)} AS numeric),
        ${input.channel},
        ${input.recipientE164},
        ${input.locale},
        ${key},
        'pending',
        ${now},
        ${now}
      )
      ON CONFLICT (idempotency_key) DO NOTHING
    `;
    return { enqueued: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes('unique') || msg.includes('duplicate')) {
      return { enqueued: true, reason: 'already_enqueued' };
    }
    return { enqueued: false, reason: msg.slice(0, 200) };
  }
}

export async function claimDueEscalationDeliveries(limit = 15): Promise<EscalationDeliveryRow[]> {
  const owner = claimOwner();
  const leaseUntil = new Date(Date.now() + 60_000);
  const now = new Date();
  const claimed: EscalationDeliveryRow[] = [];

  for (let i = 0; i < limit; i += 1) {
    const picked = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id::text AS id
        FROM pos_escalation_deliveries
        WHERE status IN ('pending', 'failed', 'attempting')
          AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
          AND (claim_until IS NULL OR claim_until < ${now})
          AND attempt_count < ${posEscalationMaxAttempts()}
        ORDER BY id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      `;
      if (!rows.length) return null;
      const id = rows[0].id;
      await tx.$executeRaw`
        UPDATE pos_escalation_deliveries
        SET claim_owner = ${owner},
            claim_until = ${leaseUntil},
            attempt_count = attempt_count + 1,
            updated_at = ${now}
        WHERE id = CAST(${id} AS bigint)
      `;
      const full = await tx.$queryRaw<EscalationDeliveryRow[]>`
        SELECT id::text AS id, order_id::text AS order_id, restaurant_id::text AS restaurant_id,
               channel, recipient_e164, locale, idempotency_key, status,
               twilio_sid, attempt_count
        FROM pos_escalation_deliveries
        WHERE id = CAST(${id} AS bigint)
      `;
      return full[0] ?? null;
    });
    if (!picked) break;
    claimed.push(picked);
  }
  return claimed;
}

function backoffSeconds(attempts: number): number {
  return Math.min(attempts * 15, 300);
}

export async function releaseEscalationClaim(deliveryId: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET claim_owner = NULL, claim_until = NULL, updated_at = NOW()
    WHERE id = CAST(${deliveryId} AS bigint)
  `;
}

export async function markEscalationDeliverySent(
  deliveryId: string,
  twilioSid: string
): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = 'sent',
        twilio_sid = ${twilioSid},
        sent_at = ${now},
        claim_owner = NULL,
        claim_until = NULL,
        last_error = NULL,
        updated_at = ${now}
    WHERE id = CAST(${deliveryId} AS bigint)
  `;
}

export async function markEscalationDeliveryFailed(
  deliveryId: string,
  error: string,
  opts?: { ambiguous?: boolean; channel?: EscalationChannel; retryable?: boolean }
): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ attempt_count: number; channel: string }>>`
    SELECT attempt_count, channel FROM pos_escalation_deliveries WHERE id = CAST(${deliveryId} AS bigint)
  `;
  const attempts = rows[0]?.attempt_count ?? 1;
  const channel = (opts?.channel ?? rows[0]?.channel ?? 'whatsapp') as EscalationChannel;

  if (opts?.ambiguous && channel === 'voice') {
    await markVoiceAmbiguousReconciliationRequired(deliveryId, error);
    return;
  }

  const next = new Date(Date.now() + backoffSeconds(attempts) * 1000);
  const status = opts?.ambiguous ? 'attempting' : 'failed';
  const nextAt = opts?.retryable === false ? null : next;
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = ${status},
        last_error = ${error.slice(0, 2000)},
        next_attempt_at = ${nextAt},
        claim_owner = NULL,
        claim_until = NULL,
        updated_at = NOW()
    WHERE id = CAST(${deliveryId} AS bigint)
      AND twilio_sid IS NULL
  `;
}

export async function markVoiceAmbiguousReconciliationRequired(
  deliveryId: string,
  error: string
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = 'reconciliation_required',
        last_error = ${`ambiguous:${error}`.slice(0, 2000)},
        next_attempt_at = NULL,
        claim_owner = NULL,
        claim_until = NULL,
        updated_at = NOW()
    WHERE id = CAST(${deliveryId} AS bigint)
      AND channel = 'voice'
      AND twilio_sid IS NULL
  `;
}

/** Expired in-flight voice dials — do not auto re-dial (await callback or ops). */
export async function releaseStaleVoiceDialingAttempts(): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = 'reconciliation_required',
        last_error = COALESCE(last_error, 'dialing_lease_expired'),
        next_attempt_at = NULL,
        claim_owner = NULL,
        claim_until = NULL,
        updated_at = ${now}
    WHERE channel = 'voice'
      AND status = 'dialing'
      AND twilio_sid IS NULL
      AND claim_until IS NOT NULL
      AND claim_until < ${now}
  `;
}

async function beginVoiceDeliveryAttempt(
  deliveryId: string,
  attemptSeq: number,
  token: string
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE pos_escalation_deliveries
    SET status = 'dialing',
        voice_attempt_seq = ${attemptSeq},
        voice_callback_token = ${token},
        updated_at = NOW()
    WHERE id = CAST(${deliveryId} AS bigint)
      AND channel = 'voice'
      AND twilio_sid IS NULL
      AND status IN ('pending', 'failed')
    RETURNING id::text AS id
  `;
  return rows.length > 0;
}

export async function markEscalationDeliverySkipped(deliveryId: string, reason: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = 'skipped',
        last_error = ${reason.slice(0, 500)},
        claim_owner = NULL,
        claim_until = NULL,
        updated_at = NOW()
    WHERE id = CAST(${deliveryId} AS bigint)
  `;
}

export async function processEscalationDelivery(row: EscalationDeliveryRow): Promise<void> {
  const valid = await revalidateOrderForEscalationSend(row.order_id, row.restaurant_id);
  if (!valid.ok) {
    await markEscalationDeliverySkipped(row.id, valid.reason);
    return;
  }

  if (row.twilio_sid) {
    await markEscalationDeliverySent(row.id, row.twilio_sid);
    return;
  }

  if (row.channel === 'whatsapp') {
    const result = await dispatchPosEscalationWhatsapp({
      orderId: row.order_id,
      restaurantId: Number(row.restaurant_id),
      toPhone: row.recipient_e164,
      locale: row.locale === 'en' ? 'en' : 'he',
      idempotencyKey: row.idempotency_key,
    });
    if (result.ok && result.sid) {
      await markEscalationDeliverySent(row.id, result.sid);
      return;
    }
    if (result.skipped) {
      await markEscalationDeliverySkipped(row.id, result.reason ?? 'skipped');
      return;
    }
    await markEscalationDeliveryFailed(row.id, result.error ?? 'whatsapp_failed', {
      ambiguous: result.ambiguous,
      channel: 'whatsapp',
    });
    return;
  }

  if (row.status === 'reconciliation_required') {
    if (row.twilio_sid) {
      await markEscalationDeliverySent(row.id, row.twilio_sid);
    }
    return;
  }
  if (row.status === 'dialing') {
    if (row.twilio_sid) {
      await markEscalationDeliverySent(row.id, row.twilio_sid);
    }
    return;
  }

  const attemptSeq = row.attempt_count;
  const token = buildVoiceCallbackToken(row.id, attemptSeq);
  const statusCallbackUrl = buildVoiceStatusCallbackUrl(row.id, attemptSeq);
  if (!token || !statusCallbackUrl) {
    await markEscalationDeliveryFailed(row.id, 'voice_callback_url_missing', {
      channel: 'voice',
      retryable: false,
    });
    return;
  }
  const began = await beginVoiceDeliveryAttempt(row.id, attemptSeq, token);
  if (!began) return;

  const voice = await placePosEscalationVoiceCall({
    toE164: row.recipient_e164,
    locale: row.locale === 'en' ? 'en' : 'he',
    statusCallbackUrl,
  });
  if (voice.ok) {
    await markEscalationDeliverySent(row.id, voice.sid);
    return;
  }
  await markEscalationDeliveryFailed(row.id, voice.errorMessage, {
    ambiguous: voice.ambiguous,
    channel: 'voice',
    retryable: voice.retryable,
  });
}

async function applyVoiceTerminalStatusBySid(input: {
  callSid: string;
  callStatus: string;
  errorCode?: string;
  errorMessage?: string;
}): Promise<void> {
  const terminal = new Set(['completed', 'busy', 'failed', 'no-answer', 'canceled']);
  const status = input.callStatus.trim().toLowerCase();
  if (!terminal.has(status)) return;

  if (status === 'completed') {
    await prisma.$executeRaw`
      UPDATE pos_escalation_deliveries
      SET status = 'completed',
          last_error = NULL,
          updated_at = NOW()
      WHERE twilio_sid = ${input.callSid}
    `;
    return;
  }

  const err = [input.errorCode, input.errorMessage].filter(Boolean).join(':').slice(0, 500);
  await prisma.$executeRaw`
    UPDATE pos_escalation_deliveries
    SET status = 'failed',
        last_error = ${err || status},
        updated_at = NOW()
    WHERE twilio_sid = ${input.callSid}
      AND status IN ('sent', 'attempting', 'reconciliation_required', 'dialing')
  `;
}

/** Atomic SID recovery + lifecycle update from correlated callback. */
export async function recoverVoiceDeliveryFromCallback(input: {
  deliveryId: string;
  attemptSeq: number;
  token: string;
  callSid: string;
  callStatus: string;
  errorCode?: string;
  errorMessage?: string;
}): Promise<boolean> {
  if (!input.callSid || !verifyVoiceCallbackToken(input.deliveryId, input.attemptSeq, input.token)) {
    return false;
  }

  const callStatus = input.callStatus.trim().toLowerCase();
  const now = new Date();

  const recovered = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE pos_escalation_deliveries
    SET twilio_sid = ${input.callSid},
        status = 'sent',
        sent_at = COALESCE(sent_at, ${now}),
        last_error = NULL,
        claim_owner = NULL,
        claim_until = NULL,
        updated_at = ${now}
    WHERE id = CAST(${input.deliveryId} AS bigint)
      AND channel = 'voice'
      AND voice_attempt_seq = ${input.attemptSeq}
      AND voice_callback_token = ${input.token}
      AND (twilio_sid IS NULL OR twilio_sid = ${input.callSid})
    RETURNING id::text AS id
  `;
  if (!recovered.length) return false;

  const terminal = new Set(['completed', 'busy', 'failed', 'no-answer', 'canceled']);
  if (!terminal.has(callStatus)) return true;

  await applyVoiceTerminalStatusBySid({
    callSid: input.callSid,
    callStatus,
    errorCode: input.errorCode,
    errorMessage: input.errorMessage,
  });
  return true;
}

export async function applyVoiceStatusCallback(input: {
  deliveryId?: string;
  attemptSeq?: number;
  token?: string;
  callSid: string;
  callStatus: string;
  errorCode?: string;
  errorMessage?: string;
}): Promise<void> {
  if (!input.callSid) return;

  const deliveryId = input.deliveryId?.trim();
  const token = input.token?.trim();
  const attemptRaw = input.attemptSeq;
  const attemptSeq =
    attemptRaw != null && Number.isFinite(Number(attemptRaw)) ? Number(attemptRaw) : null;

  if (deliveryId && token && attemptSeq != null) {
    const ok = await recoverVoiceDeliveryFromCallback({
      deliveryId,
      attemptSeq,
      token,
      callSid: input.callSid,
      callStatus: input.callStatus,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
    });
    if (ok) return;
  }

  await applyVoiceTerminalStatusBySid(input);
}

/** Orders due for escalation enqueue. */
export async function listOrdersDueForEscalation(
  thresholdMs: number,
  limit: number
): Promise<Array<{ order_id: string; restaurant_id: string }>> {
  const threshold = new Date(Date.now() - thresholdMs);
  return prisma.$queryRaw<Array<{ order_id: string; restaurant_id: string }>>`
    SELECT o.id::text AS order_id, o.restaurant_id::text AS restaurant_id
    FROM orders o
    INNER JOIN order_fulfillment_outbox f ON o.id::numeric = f.order_id
    INNER JOIN restaurants r ON r.id = CAST(o.restaurant_id AS bigint)
    WHERE r.pos_system IS TRUE
      AND o.order_type <> 'pos'
      AND o.is_manual_dispatch IS FALSE
      AND o.order_status IN ('pending', 'confirmed')
      AND f.pos_delivery_eligible_at IS NOT NULL
      AND f.pos_delivery_eligible_at <= ${threshold}
      AND f.pos_acknowledged_at IS NULL
    ORDER BY f.pos_delivery_eligible_at ASC
    LIMIT ${limit}
  `;
}

export async function backfillEligibleTimestamps(limit: number): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ order_id: string }>>`
    SELECT o.id::text AS order_id
    FROM orders o
    INNER JOIN order_fulfillment_outbox f ON o.id::numeric = f.order_id
    INNER JOIN restaurants r ON r.id = CAST(o.restaurant_id AS bigint)
    WHERE r.pos_system IS TRUE
      AND f.pos_delivery_eligible_at IS NULL
      AND o.order_type <> 'pos'
      AND o.order_status IN ('pending', 'confirmed', 'pending_payment')
    ORDER BY o.id DESC
    LIMIT ${limit}
  `;
  const { stampPosDeliveryEligibleForOrder } = await import('./eligibility');
  let n = 0;
  for (const row of rows) {
    if (await stampPosDeliveryEligibleForOrder(row.order_id)) {
      n += 1;
    }
  }
  return n;
}