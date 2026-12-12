import { createHmac, timingSafeEqual } from 'crypto';
import { twilioAuthToken } from '../../whatsapp/config';
import { twilioVoiceStatusCallbackUrl } from './config';

export function buildVoiceCallbackToken(deliveryId: string, attemptSeq: number): string | null {
  const secret = twilioAuthToken();
  if (!secret) return null;
  return createHmac('sha256', secret)
    .update(`pos_voice_esc:${deliveryId}:${attemptSeq}`)
    .digest('hex')
    .slice(0, 48);
}

export function verifyVoiceCallbackToken(
  deliveryId: string,
  attemptSeq: number,
  token: string
): boolean {
  const expected = buildVoiceCallbackToken(deliveryId, attemptSeq);
  if (!expected || !token.trim()) return false;
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(token.trim());
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Status callback URL with delivery correlation query params (Twilio POSTs to full URL). */
export function buildVoiceStatusCallbackUrl(deliveryId: string, attemptSeq: number): string | null {
  const base = twilioVoiceStatusCallbackUrl();
  const token = buildVoiceCallbackToken(deliveryId, attemptSeq);
  if (!base || !token) return null;
  const sep = base.includes('?') ? '&' : '?';
  const q = new URLSearchParams({
    delivery_id: deliveryId,
    attempt: String(attemptSeq),
    token,
  });
  return `${base}${sep}${q.toString()}`;
}