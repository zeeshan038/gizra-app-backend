import prisma from '../../config/database';
import { isWhatsappCartTwilioEnabled } from './config';
import { resolveWhatsappLocale } from './locale';
import { enqueueWhatsappMessage } from './messages';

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
  if (!session.customer_phone?.trim()) {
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

  const userId = Number(session.user_id);
  const user = Number.isFinite(userId)
    ? await prisma.users.findUnique({
        where: { id: BigInt(userId) },
        select: {
          id: true,
          f_name: true,
          current_language_key: true,
          whatsapp_marketing_opt_in: true,
        },
      })
    : null;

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

  const locale = resolveWhatsappLocale(user.current_language_key);
  const name =
    session.customer_name?.trim() ||
    user.f_name?.trim() ||
    (locale === 'he' ? 'לקוח/ה' : 'Customer');

  const result = await enqueueWhatsappMessage({
    messageType: 'abandoned_cart',
    locale,
    toPhone: session.customer_phone,
    variables: { '1': name },
    idempotencyKey: `abandoned_cart:${session.id}`,
    userId: user.id,
    abandonedCartId: session.id,
    requireMarketingOptIn: true,
  });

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
