import { createHmac, timingSafeEqual } from 'crypto';
import { twilioAuthToken } from './config';

/**
 * Validate Twilio webhook signature (X-Twilio-Signature).
 * @see https://www.twilio.com/docs/usage/security#validating-requests
 */
export function validateTwilioSignature(
  signature: string | undefined,
  url: string,
  params: Record<string, string>
): boolean {
  const token = twilioAuthToken();
  if (!token || !signature) return false;

  const sortedKeys = Object.keys(params).sort();
  let data = url;
  for (const key of sortedKeys) {
    data += key + (params[key] ?? '');
  }

  const expected = createHmac('sha1', token).update(Buffer.from(data, 'utf8')).digest('base64');
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function twilioSignatureRequired(): boolean {
  const raw = process.env.TWILIO_VALIDATE_SIGNATURE?.trim().toLowerCase();
  if (raw == null || raw === '') {
    return process.env.NODE_ENV === 'production';
  }
  return raw === '1' || raw === 'true' || raw === 'yes';
}
