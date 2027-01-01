import prisma from '../../config/database';
import { isAbandonedCartReminderEnabled } from '../analytics/config';
import { sendTwilioContentTemplate } from './client';
import {
  isWhatsappMasterEnabled,
  resolveContentSid,
  twilioCredentialsReady,
  twilioWhatsappFrom,
  whatsappMaxSendAttempts,
} from './config';
import { toWhatsappAddress } from './phone';
import type { WhatsappLocale, WhatsappMessageType } from './types';
import { MARKETING_MESSAGE_TYPES } from './types';
import { hasWhatsappMarketingOptIn } from './consent';
import { isPhoneOtpVerified } from '../consumer/whatsappConsent';
import { requiresOrderLifecycleRevalidation } from './orderLifecycleWhatsappRevalidation';

export type EnqueueWhatsappInput = {
  messageType: WhatsappMessageType;
  locale: WhatsappLocale;
  toPhone: string;
  variables: Record<string, string>;
  idempotencyKey: string;
  userId?: number | bigint | null;
  orderId?: number | bigint | null;
  abandonedCartId?: number | bigint | null;
  broadcastId?: number | bigint | null;
  couponId?: number | bigint | null;
  mediaUrl?: string | null;
  /** Send immediately (default true). Broadcast worker sets false and processes later. */
  sendNow?: boolean;
  /** When sendNow is false, earliest worker attempt (defaults to now). */
  nextAttemptAt?: Date;
  /** Skip marketing consent check (only for transactional). */
  requireMarketingOptIn?: boolean;
};

function dec(v: number | bigint | null | undefined) {
  if (v == null) return null;
  return typeof v === 'bigint' ? Number(v) : v;
}

/**
 * Idempotent enqueue + optional immediate send.
 * Never logs OTP / secret variables (strips keys named otp/code from stored JSON for login_otp).
 */
export async function enqueueWhatsappMessage(
  input: EnqueueWhatsappInput
): Promise<{ id: string; status: string; skipped?: string }> {
  if (!isWhatsappMasterEnabled()) {
    return { id: '0', status: 'skipped', skipped: 'whatsapp_disabled' };
  }
  if (!twilioCredentialsReady()) {
    return { id: '0', status: 'skipped', skipped: 'twilio_credentials_missing' };
  }

  const contentSid = resolveContentSid(input.messageType, input.locale);
  if (!contentSid) {
    return { id: '0', status: 'skipped', skipped: 'content_sid_missing' };
  }

  const to = toWhatsappAddress(input.toPhone);
  if (!to) {
    return { id: '0', status: 'skipped', skipped: 'invalid_phone' };
  }

  const needsConsent =
    input.requireMarketingOptIn ?? MARKETING_MESSAGE_TYPES.has(input.messageType);
  if (needsConsent && input.userId != null) {
    const opted = await hasWhatsappMarketingOptIn(input.userId);
    if (!opted) {
      return { id: '0', status: 'skipped', skipped: 'marketing_opt_out' };
    }
  } else if (needsConsent && input.userId == null) {
    return { id: '0', status: 'skipped', skipped: 'marketing_opt_out_no_user' };
  }

  const existing = await prisma.whatsapp_messages.findUnique({
    where: { idempotency_key: input.idempotencyKey },
  });
  if (existing) {
    // Already claimed / sent — never send again for this key
    if (existing.twilio_sid || ['sent', 'delivered', 'read', 'queued'].includes(existing.status)) {
      return { id: existing.id.toString(), status: existing.status };
    }
    // allow retry of failed via worker / sendNow only when no Twilio SID yet
  }

  const safeVars =
    input.messageType === 'login_otp'
      ? { '1': '[redacted]' }
      : { ...input.variables };

  const now = new Date();
  const nextAttempt = input.sendNow === false && input.nextAttemptAt ? input.nextAttemptAt : now;
  let row = existing;
  let wonInsert = Boolean(existing && !existing.twilio_sid && existing.status === 'failed');

  if (!row) {
    try {
      row = await prisma.whatsapp_messages.create({
        data: {
          message_type: input.messageType,
          locale: input.locale,
          status: 'queued',
          to_phone: to,
          from_phone: twilioWhatsappFrom(),
          user_id: dec(input.userId),
          order_id: dec(input.orderId),
          abandoned_cart_id: dec(input.abandonedCartId),
          broadcast_id: dec(input.broadcastId),
          coupon_id: dec(input.couponId),
          content_sid: contentSid,
          idempotency_key: input.idempotencyKey,
          variables_json: JSON.stringify(safeVars),
          media_url: input.mediaUrl?.trim() || null,
          queued_at: nextAttempt,
          next_attempt_at: nextAttempt,
          created_at: now,
          updated_at: now,
        },
      });
      wonInsert = true;
    } catch (e: unknown) {
      // Concurrent duplicate — unique idempotency_key; do not send again
      const code = (e as { code?: string })?.code;
      if (code === 'P2002') {
        const raced = await prisma.whatsapp_messages.findUnique({
          where: { idempotency_key: input.idempotencyKey },
        });
        if (raced) {
          return { id: raced.id.toString(), status: raced.status };
        }
      }
      throw e;
    }
  }

  if (!row) {
    return { id: '0', status: 'skipped', skipped: 'create_failed' };
  }

  if (input.sendNow === false) {
    return { id: row.id.toString(), status: 'queued' };
  }

  // Only the insert winner (or failed retry) may call Twilio
  if (!wonInsert) {
    return { id: row.id.toString(), status: row.status };
  }

  if (input.orderId != null && requiresOrderLifecycleRevalidation(input.messageType)) {
    const { revalidateQueuedOrderLifecycleWhatsappRow } = await import(
      './orderLifecycleWhatsappRevalidation'
    );
    const maySend = await revalidateQueuedOrderLifecycleWhatsappRow({
      id: row.id,
      message_type: row.message_type,
      order_id: dec(input.orderId),
      twilio_sid: row.twilio_sid,
    });
    if (!maySend) {
      return { id: row.id.toString(), status: 'skipped', skipped: 'stale_order_lifecycle' };
    }
  }

  return sendQueuedWhatsappMessage(row.id, input.variables);
}

export async function sendQueuedWhatsappMessage(
  messageId: bigint,
  variablesOverride?: Record<string, string>
): Promise<{ id: string; status: string; skipped?: string }> {
  const row = await prisma.whatsapp_messages.findUnique({ where: { id: messageId } });
  if (!row) return { id: '0', status: 'skipped', skipped: 'not_found' };
  // Twilio already accepted this row — never POST again (status callbacks update delivered/read)
  if (row.twilio_sid || ['sent', 'delivered', 'read'].includes(row.status)) {
    return { id: row.id.toString(), status: row.status };
  }
  if (
    row.next_attempt_at &&
    row.next_attempt_at.getTime() > Date.now() &&
    row.status === 'queued'
  ) {
    return { id: row.id.toString(), status: 'queued', skipped: 'not_due_yet' };
  }

  const maxAttempts = whatsappMaxSendAttempts();
  if (Number(row.attempts) >= maxAttempts) {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'failed',
        failed_at: new Date(),
        error_message: 'max_attempts_exceeded',
        updated_at: new Date(),
      },
    });
    return { id: row.id.toString(), status: 'failed' };
  }

  let variables: Record<string, string> = variablesOverride ?? {};
  if (!variablesOverride && row.variables_json) {
    try {
      variables = JSON.parse(row.variables_json) as Record<string, string>;
    } catch {
      variables = {};
    }
  }

  // Re-check at send time: the customer may have replied STOP, or ordered, since this was queued
  const marketing = MARKETING_MESSAGE_TYPES.has(row.message_type as WhatsappMessageType);
  let cancelReason: string | null = null;
  if (marketing && row.user_id != null && !(await hasWhatsappMarketingOptIn(Number(row.user_id)))) {
    cancelReason = 'marketing_opt_out';
  } else if (row.message_type === 'abandoned_cart' && !isAbandonedCartReminderEnabled()) {
    cancelReason = 'reminders_disabled';
  } else if (row.message_type === 'abandoned_cart' && row.abandoned_cart_id != null) {
    const cart = await prisma.abandoned_cart_sessions.findUnique({
      where: { id: BigInt(Number(row.abandoned_cart_id)) },
      select: { status: true },
    });
    const user =
      row.user_id != null
        ? await prisma.users.findUnique({
            where: { id: BigInt(Number(row.user_id)) },
            select: { phone: true, phone_verified_number: true },
          })
        : null;
    if (cart?.status !== 'abandoned') cancelReason = 'cart_no_longer_abandoned';
    else if (!user || !isPhoneOtpVerified(user) || toWhatsappAddress(user.phone) !== row.to_phone) {
      cancelReason = 'phone_not_verified';
    }
  }
  if (cancelReason) {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: { status: 'canceled', error_message: cancelReason, updated_at: new Date() },
    });
    return { id: row.id.toString(), status: 'canceled', skipped: cancelReason };
  }

  if (row.message_type === 'app_store_review') {
    const {
      revalidateAppStoreReviewWhatsappRow,
      resolveCustomerPlatform,
      buildAppStoreReviewVariables,
    } = await import('./appStoreReviewWhatsapp');
    const check = await revalidateAppStoreReviewWhatsappRow({
      id: row.id,
      order_id: row.order_id != null ? Number(row.order_id) : null,
      user_id: row.user_id != null ? Number(row.user_id) : null,
      twilio_sid: row.twilio_sid,
    });
    if (!check.ok) {
      return { id: row.id.toString(), status: 'skipped', skipped: check.reason };
    }
    if (row.user_id != null && row.order_id != null) {
      const platform = await resolveCustomerPlatform(Number(row.user_id));
      const [user, order] = await Promise.all([
        prisma.users.findUnique({
          where: { id: BigInt(Number(row.user_id)) },
          select: { f_name: true },
        }),
        prisma.orders.findUnique({
          where: { id: BigInt(Number(row.order_id)) },
          select: { restaurant_id: true },
        }),
      ]);
      const restaurant = order
        ? await prisma.restaurants.findUnique({
            where: { id: BigInt(Number(order.restaurant_id)) },
            select: { name: true },
          })
        : null;
      const locale = (row.locale as 'he' | 'en') || 'he';
      variables = await buildAppStoreReviewVariables({
        userId: Number(row.user_id),
        restaurantName: restaurant?.name ?? '',
        customerFirstName: user?.f_name ?? null,
        locale,
        platform,
      });
    }
  }

  if (requiresOrderLifecycleRevalidation(row.message_type) && row.order_id != null) {
    const { revalidateQueuedOrderLifecycleWhatsappRow } = await import(
      './orderLifecycleWhatsappRevalidation'
    );
    const maySend = await revalidateQueuedOrderLifecycleWhatsappRow({
      id: row.id,
      message_type: row.message_type,
      order_id: row.order_id != null ? Number(row.order_id) : null,
      twilio_sid: row.twilio_sid,
    });
    if (!maySend) {
      return { id: row.id.toString(), status: 'skipped', skipped: 'stale_order_lifecycle' };
    }
  }

  // OTP vars are redacted in DB — caller must pass override for login_otp
  if (row.message_type === 'driver_order_request' && row.idempotency_key && row.order_id != null) {
    const { revalidateQueuedDriverOrderRequestRow } = await import('./driverOrderRequestWhatsapp');
    const maySend = await revalidateQueuedDriverOrderRequestRow(
      row.id,
      row.idempotency_key,
      row.order_id != null ? Number(row.order_id) : null,
      row.queued_at ?? row.created_at
    );
    if (!maySend) {
      return { id: row.id.toString(), status: 'skipped', skipped: 'stale_driver_order_request' };
    }
  }

  if (row.message_type === 'super_admin_stuck_order' && row.idempotency_key && row.order_id != null) {
    const { revalidateQueuedStuckOrderRow } = await import('./superAdminStuckOrderWhatsapp');
    const maySend = await revalidateQueuedStuckOrderRow(
      row.id,
      row.idempotency_key,
      row.order_id != null ? Number(row.order_id) : null
    );
    if (!maySend) {
      return { id: row.id.toString(), status: 'skipped', skipped: 'stale_stuck_order' };
    }
  }

  if (row.message_type === 'login_otp' && !variablesOverride) {
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'failed',
        failed_at: new Date(),
        error_message: 'otp_variables_not_available_for_retry',
        updated_at: new Date(),
      },
    });
    return { id: row.id.toString(), status: 'failed', skipped: 'otp_no_retry' };
  }

  const contentSid = row.content_sid || resolveContentSid(row.message_type as WhatsappMessageType, (row.locale as 'he' | 'en') || 'he');
  if (!contentSid) {
    return { id: row.id.toString(), status: 'skipped', skipped: 'content_sid_missing' };
  }

  // Claim the row so the enqueue call and the worker cannot both POST it
  const claim = await prisma.whatsapp_messages.updateMany({
    where: {
      id: row.id,
      twilio_sid: null,
      status: row.status,
      attempts: row.attempts,
      next_attempt_at: row.next_attempt_at,
    },
    data: {
      status: 'queued',
      next_attempt_at: new Date(Date.now() + 5 * 60_000),
      updated_at: new Date(),
    },
  });
  if (claim.count === 0) {
    // Not a skip: the other sender is delivering it, so callers must treat it as accepted
    return { id: row.id.toString(), status: 'queued' };
  }

  const result = await sendTwilioContentTemplate({
    toWhatsapp: row.to_phone,
    contentSid,
    variables,
    mediaUrl: row.media_url,
  });

  const attempts = Number(row.attempts) + 1;
  const now = new Date();

  if (!result.ok) {
    const backoffSec = Math.min(3600, 30 * Math.pow(2, attempts - 1));
    await prisma.whatsapp_messages.update({
      where: { id: row.id },
      data: {
        status: 'failed',
        attempts,
        error_code: result.errorCode ?? null,
        error_message: result.errorMessage,
        failed_at: now,
        next_attempt_at: new Date(now.getTime() + backoffSec * 1000),
        updated_at: now,
      },
    });
    return { id: row.id.toString(), status: 'failed' };
  }

  // Mark sent as soon as Twilio API accepts — do not leave as "queued" or the worker re-sends
  await prisma.whatsapp_messages.update({
    where: { id: row.id },
    data: {
      status: 'sent',
      twilio_sid: result.sid || null,
      attempts,
      sent_at: now,
      error_code: null,
      error_message: null,
      updated_at: now,
    },
  });

  return { id: row.id.toString(), status: 'sent' };
}

export async function applyTwilioStatusCallback(input: {
  messageSid: string;
  messageStatus: string;
  errorCode?: string;
  errorMessage?: string;
}): Promise<void> {
  const sid = input.messageSid?.trim();
  if (!sid) return;

  const row = await prisma.whatsapp_messages.findFirst({
    where: { twilio_sid: sid },
  });
  if (!row) return;

  const statusRaw = (input.messageStatus || '').toLowerCase();
  const now = new Date();
  const data: Record<string, unknown> = { updated_at: now };

  if (statusRaw === 'sent' || statusRaw === 'queued' || statusRaw === 'accepted') {
    data.status = statusRaw === 'queued' ? 'queued' : 'sent';
    if (!row.sent_at) data.sent_at = now;
  } else if (statusRaw === 'delivered') {
    data.status = 'delivered';
    data.delivered_at = now;
  } else if (statusRaw === 'read') {
    data.status = 'read';
    data.read_at = now;
  } else if (statusRaw === 'failed' || statusRaw === 'undelivered') {
    data.status = statusRaw;
    data.failed_at = now;
    data.error_code = input.errorCode ?? null;
    data.error_message = input.errorMessage?.slice(0, 500) ?? null;
  } else if (statusRaw === 'canceled') {
    data.status = 'canceled';
  } else {
    return;
  }

  await prisma.whatsapp_messages.update({
    where: { id: row.id },
    data,
  });
}
