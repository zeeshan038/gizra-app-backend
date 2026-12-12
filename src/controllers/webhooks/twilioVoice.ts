import { Request, Response } from 'express';
import { applyTwilioVoiceStatusToDelivery } from '../../utils/twilio/voice';
import {
  twilioSignatureRequired,
  validateTwilioSignature,
} from '../../utils/whatsapp/signature';

function requestUrl(req: Request): string {
  const configured = process.env.TWILIO_VOICE_WEBHOOK_PUBLIC_URL?.trim();
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  const pathAndQuery = req.originalUrl;
  if (configured) {
    if (configured.includes('?')) return configured;
    const q = pathAndQuery.includes('?') ? pathAndQuery.slice(pathAndQuery.indexOf('?')) : '';
    return `${configured.replace(/\/$/, '')}${q}`;
  }
  return `${proto}://${host}${pathAndQuery}`;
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
 * Twilio Voice call status callback (POS escalation outbound calls).
 * @Route POST /api/webhooks/twilio/voice/status
 */
export const twilioVoiceStatusWebhook = async (req: Request, res: Response): Promise<any> => {
  if (!assertSignature(req)) {
    return res.status(403).type('text/plain').send('Invalid signature');
  }

  const params = formParams(req);
  const q = req.query as Record<string, string | undefined>;
  try {
    await applyTwilioVoiceStatusToDelivery({
      deliveryId: q.delivery_id,
      attemptSeq: q.attempt != null ? Number(q.attempt) : undefined,
      token: q.token,
      callSid: params.CallSid || params.Sid || '',
      callStatus: params.CallStatus || '',
      errorCode: params.ErrorCode,
      errorMessage: params.ErrorMessage,
    });
  } catch (e) {
    console.error('[twilio/voice/status]', e);
  }
  return res.status(200).type('text/plain').send('OK');
};