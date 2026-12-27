import prisma from '../../config/database';
import { isWhatsappCartTwilioEnabled } from './config';
import { resolveWhatsappLocale } from './locale';
import { enqueueWhatsappMessage } from './messages';
import { isPhoneOtpVerified } from '../consumer/whatsappConsent';

/**
 * Send abandoned-cart template via Twilio (requires marketing opt-in).
 */
export async function sendAbandonedCartWhatsappTwilio(
  sessionId: bigint
): Promise<'sent' | 'skipped' | 'failed'> {
  if (!isWhatsappCartTwilioEnabled()) {
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: {
        whatsapp_status: 'skipped',
        whatsapp_last_error: 'whatsapp_recovery_twilio_disabled',
        updated_at: new Date(),
      },
    });
    return 'skipped';
  }

  const session = await prisma.abandoned_cart_sessions.findUnique({
    where: { id: sessionId },
  });
  if (!session || session.status !== 'abandoned') return 'skipped';
  if (session.whatsapp_status === 'sent') return 'sent';

  // A message already exists for this cart: mirror it. The WhatsApp worker owns its retries.
  const existing = await prisma.whatsapp_messages.findUnique({
    where: { idempotency_key: `abandoned_cart:${session.id}` },
  });
  if (existing) {
    const accepted = Boolean(existing.twilio_sid) || ['sent', 'delivered', 'read'].includes(existing.status);
    const status = accepted
      ? 'sent'
      : existing.status === 'queued'
        ? 'pending'
        : existing.status === 'canceled'
          ? 'skipped'
          : 'failed';
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: {
        whatsapp_status: status,
        ...(accepted ? { whatsapp_sent_at: existing.sent_at ?? new Date() } : {}),
        ...(status === 'failed' ? { whatsapp_attempts: Number(session.whatsapp_attempts) + 1 } : {}),
        whatsapp_last_error:
          status === 'failed' ? 'twilio_send_failed' : status === 'skipped' ? 'message_canceled' : null,
        updated_at: new Date(),
      },
    });
    return status === 'pending' ? 'skipped' : status;
  }

  const userId = Number(session.user_id);
  const user = Number.isFinite(userId)
    ? await prisma.users.findUnique({
        where: { id: BigInt(userId) },
        select: {
          id: true,
          f_name: true,
          phone: true,
          phone_verified_number: true,
          current_language_key: true,
          whatsapp_marketing_opt_in: true,
        },
      })
    : null;

  // Use the current profile phone: it may have been added, corrected or removed since the cart was saved
  const toPhone = user ? user.phone?.trim() : session.customer_phone?.trim();
  if (!toPhone) {
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: {
        whatsapp_status: 'skipped',
        whatsapp_last_error: 'missing_customer_phone',
        updated_at: new Date(),
      },
    });
    return 'skipped';
  }

  if (!user?.whatsapp_marketing_opt_in) {
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: {
        whatsapp_status: 'skipped',
        whatsapp_last_error: 'marketing_opt_out',
        whatsapp_attempts: Number(session.whatsapp_attempts) + 1,
        updated_at: new Date(),
      },
    });
    return 'skipped';
  }

  if (!isPhoneOtpVerified(user)) {
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: {
        whatsapp_status: 'skipped',
        whatsapp_last_error: 'phone_not_verified',
        updated_at: new Date(),
      },
    });
    return 'skipped';
  }

  const locale = resolveWhatsappLocale(user.current_language_key);
  const name =
    session.customer_name?.trim() ||
    user.f_name?.trim() ||
    (locale === 'he' ? 'לקוח/ה' : 'Customer');

  const result = await enqueueWhatsappMessage({
    messageType: 'abandoned_cart',
    locale,
    toPhone,
    variables: { '1': name },
    idempotencyKey: `abandoned_cart:${session.id}`,
    userId: user.id,
    abandonedCartId: session.id,
    requireMarketingOptIn: true,
  });

  // Another worker holds the send; check again on the next tick
  if (result.status === 'queued') {
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: { whatsapp_status: 'pending', whatsapp_last_error: null, updated_at: new Date() },
    });
    return 'skipped';
  }

  const attempts = Number(session.whatsapp_attempts) + 1;
  if (result.skipped) {
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: {
        whatsapp_status: 'skipped',
        whatsapp_last_error: result.skipped,
        whatsapp_attempts: attempts,
        updated_at: new Date(),
      },
    });
    return 'skipped';
  }

  if (result.status === 'failed') {
    await prisma.abandoned_cart_sessions.update({
      where: { id: sessionId },
      data: {
        whatsapp_status: 'failed',
        whatsapp_last_error: 'twilio_send_failed',
        whatsapp_attempts: attempts,
        updated_at: new Date(),
      },
    });
    return 'failed';
  }

  await prisma.abandoned_cart_sessions.update({
    where: { id: sessionId },
    data: {
      whatsapp_status: 'sent',
      whatsapp_sent_at: new Date(),
      whatsapp_attempts: attempts,
      whatsapp_last_error: null,
      updated_at: new Date(),
    },
  });
  return 'sent';
}
