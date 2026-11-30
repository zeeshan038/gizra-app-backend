import prisma from '../../config/database';
import { isWhatsappOtpEnabled } from './config';
import { resolveWhatsappLocale } from './locale';
import { enqueueWhatsappMessage } from './messages';

/**
 * Send login OTP via WhatsApp template. Does not replace SMS — caller may send both.
 * OTP value is passed only to Twilio, not stored in whatsapp_messages variables.
 */
export async function sendWhatsappLoginOtp(
  phone: string,
  otp: string,
  opts?: { userId?: number | bigint | null; language?: string | null }
): Promise<{ sent: boolean; reason?: string }> {
  if (!isWhatsappOtpEnabled()) {
    return { sent: false, reason: 'whatsapp_otp_disabled' };
  }

  let lang = opts?.language;
  let userId = opts?.userId ?? null;

  if (userId == null || lang == null) {
    const user = await prisma.users.findFirst({
      where: { phone: phone.trim() },
      select: { id: true, current_language_key: true },
    });
    if (user) {
      userId = userId ?? user.id;
      lang = lang ?? user.current_language_key;
    }
  }

  const locale = resolveWhatsappLocale(lang);
  // Unique per send window so resend works; still rate-limited by login OTP layer
  const idempotencyKey = `login_otp:${phone.trim()}:${Date.now()}`;

  const result = await enqueueWhatsappMessage({
    messageType: 'login_otp',
    locale,
    toPhone: phone,
    variables: { '1': otp },
    idempotencyKey,
    userId,
    requireMarketingOptIn: false,
    sendNow: true,
  });

  if (result.skipped) {
    return { sent: false, reason: result.skipped };
  }
  return { sent: result.status === 'sent' || result.status === 'queued' };
}
