import prisma from '../../config/database';
import { normalizePhoneE164 } from '../whatsapp/phone';
import { sendWhatsappLoginOtp } from '../whatsapp/otp';
import { generateResetOtp, secondsUntilOtpResend } from './passwordResetDb';
import { sendConsumerOtpSms } from './sendConsumerOtpSms';
import { isValidCustomerPhone } from './whatsappConsent';

/**
 * Proof that a signed-in customer holds their profile phone. Reuses the OTP table and senders.
 * Unlike login OTP, the code is never returned in the API response.
 */
const PURPOSE = 'verify_phone';
const MAX_ATTEMPTS = 5;

type OtpRow = { phone: string; token: string; created_at: Date; otp_hit_count: number };

/** One pending code per customer, so changing the number does not reset the resend cooldown. */
const rowKey = (userId: number) => `verify-phone:${userId}`;

function expiryMs(): number {
  const n = Number(process.env.WHATSAPP_OTP_EXPIRY_MINUTES || process.env.OTP_EXPIRY_MINUTES);
  return (Number.isFinite(n) && n > 0 ? n : 5) * 60_000;
}

async function findOtp(userId: number): Promise<OtpRow | null> {
  const rows = await prisma.$queryRaw<OtpRow[]>`
    SELECT phone, token, created_at, otp_hit_count FROM password_resets
    WHERE email = ${rowKey(userId)} AND created_by = ${PURPOSE}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export type PhoneOtpResult =
  | { ok: true }
  | { ok: false; status: number; code: string; msg: string; resend_after_seconds?: number };

const fail = (status: number, code: string, msg: string): PhoneOtpResult => ({
  ok: false,
  status,
  code,
  msg,
});

export async function sendPhoneVerificationOtp(userId: number): Promise<PhoneOtpResult> {
  const user = await prisma.users.findUnique({
    where: { id: BigInt(userId) },
    select: { phone: true, current_language_key: true },
  });
  const phone = normalizePhoneE164(user?.phone);
  if (!user || !phone || !isValidCustomerPhone(phone)) {
    return fail(400, 'invalid_phone', 'Please add a valid mobile phone number first.');
  }

  const previous = await findOtp(userId);
  const wait = secondsUntilOtpResend(previous?.created_at ?? null);
  if (wait > 0) {
    return {
      ok: false,
      status: 429,
      code: 'otp_cooldown',
      msg: `Please try again after ${wait} seconds`,
      resend_after_seconds: wait,
    };
  }

  const otp = generateResetOtp();
  await prisma.$executeRaw`
    DELETE FROM password_resets WHERE email = ${rowKey(userId)} AND created_by = ${PURPOSE}
  `;
  await prisma.$executeRaw`
    INSERT INTO password_resets (
      phone, email, token, created_at, otp_hit_count, is_blocked, is_temp_blocked, created_by
    )
    VALUES (${phone}, ${rowKey(userId)}, ${otp}, NOW(), 0, false, false, ${PURPOSE})
  `;

  let delivered = false;
  try {
    delivered = (
      await sendWhatsappLoginOtp(phone, otp, { userId, language: user.current_language_key })
    ).sent;
  } catch (e) {
    console.error('[consumer/phone-otp] WhatsApp send failed', e);
  }
  try {
    delivered = (await sendConsumerOtpSms(phone, otp)) || delivered;
  } catch (e) {
    console.error('[consumer/phone-otp] SMS send failed', e);
  }
  return delivered
    ? { ok: true }
    : fail(503, 'otp_not_sent', 'Could not send the code. Please try again.');
}

export async function verifyPhoneOtp(userId: number, otp: string): Promise<PhoneOtpResult> {
  const [row, user] = await Promise.all([
    findOtp(userId),
    prisma.users.findUnique({ where: { id: BigInt(userId) }, select: { phone: true } }),
  ]);
  const phone = normalizePhoneE164(user?.phone);
  const expired = !row || Date.now() - new Date(row.created_at).getTime() > expiryMs();
  // A code is only good for the number it was sent to
  if (!row || expired || row.phone !== phone) {
    return fail(400, 'otp_expired', 'The code has expired. Please request a new one.');
  }

  // Count the attempt before comparing, so parallel guesses cannot exceed the limit
  const counted = await prisma.$executeRaw`
    UPDATE password_resets SET otp_hit_count = otp_hit_count + 1
    WHERE email = ${rowKey(userId)} AND created_by = ${PURPOSE} AND otp_hit_count < ${MAX_ATTEMPTS}
  `;
  if (!counted) {
    return fail(429, 'otp_attempts_exceeded', 'Too many attempts. Please request a new code.');
  }
  if (row.token !== otp) return fail(400, 'invalid_otp', 'Invalid code');

  await prisma.users.update({
    where: { id: BigInt(userId) },
    data: { phone_verified_number: phone, is_phone_verified: true, updated_at: new Date() },
  });
  await prisma.$executeRaw`
    DELETE FROM password_resets WHERE email = ${rowKey(userId)} AND created_by = ${PURPOSE}
  `;
  return { ok: true };
}
