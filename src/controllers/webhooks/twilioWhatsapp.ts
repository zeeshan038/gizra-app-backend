import { Request, Response } from 'express';
import { applyTwilioStatusCallback } from '../../utils/whatsapp/messages';
import { setWhatsappMarketingOptIn } from '../../utils/whatsapp/consent';
import { normalizePhoneE164 } from '../../utils/whatsapp/phone';
import {
  twilioSignatureRequired,
  validateTwilioSignature,
} from '../../utils/whatsapp/signature';

function requestUrl(req: Request): string {
  const configured = process.env.TWILIO_WEBHOOK_PUBLIC_URL?.trim();
  if (configured) {
    // Append path of this request if base only
    if (configured.includes('/api/webhooks/twilio')) return configured;
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}${req.originalUrl.split('?')[0]}`;
}

function formParams(req: Request): Record<string, string> {
  const body = req.body as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(body || {})) {
    if (v == null) continue;
    out[k] = String(v);
  }
  return out;
}

function assertSignature(req: Request): boolean {
  if (!twilioSignatureRequired()) return true;
  const signature = req.header('X-Twilio-Signature') || undefined;
  return validateTwilioSignature(signature, requestUrl(req), formParams(req));
}

/**
 * Twilio Message status callback.
 * @Route POST /api/webhooks/twilio/whatsapp/status
 */
export const twilioWhatsappStatusWebhook = async (
  req: Request,
  res: Response
): Promise<any> => {
  if (!assertSignature(req)) {
    return res.status(403).type('text/plain').send('Invalid signature');
  }

  const params = formParams(req);
  try {
    await applyTwilioStatusCallback({
      messageSid: params.MessageSid || params.SmsSid || '',
      messageStatus: params.MessageStatus || params.SmsStatus || '',
      errorCode: params.ErrorCode,
      errorMessage: params.ErrorMessage,
    });
  } catch (e) {
    console.error('[twilio/status]', e);
  }
  return res.status(200).type('text/plain').send('OK');
};

/**
 * Inbound WhatsApp — handle STOP / הסרה (and START / הצטרף opt-in).
 * @Route POST /api/webhooks/twilio/whatsapp/inbound
 */
export const twilioWhatsappInboundWebhook = async (
  req: Request,
  res: Response
): Promise<any> => {
  if (!assertSignature(req)) {
    return res.status(403).type('text/plain').send('Invalid signature');
  }

  const params = formParams(req);
  const from = normalizePhoneE164(params.From || '');
  const body = (params.Body || '').trim();
  const normalized = body.toLowerCase();

  const isStop =
    normalized === 'stop' ||
    normalized === 'unsubscribe' ||
    body === 'הסרה' ||
    normalized.includes('הסרה');
  const isStart =
    normalized === 'start' ||
    normalized === 'subscribe' ||
    body === 'הצטרף' ||
    normalized === 'yes';

  try {
    if (from && isStop) {
      await setWhatsappMarketingOptIn({
        phone: from,
        optIn: false,
        source: 'whatsapp_stop',
      });
    } else if (from && isStart) {
      await setWhatsappMarketingOptIn({
        phone: from,
        optIn: true,
        source: 'whatsapp_start',
      });
    }
  } catch (e) {
    console.error('[twilio/inbound]', e);
  }

  // Empty TwiML — no auto-reply text (templates / separate flow)
  return res.status(200).type('text/xml').send('<Response></Response>');
};
