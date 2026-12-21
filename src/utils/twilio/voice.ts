import { twilioAccountSid, twilioAuthToken } from '../whatsapp/config';
import { twilioVoiceFromE164, twilioVoiceStatusCallbackUrl } from '../pos/escalation/config';
import type { WhatsappLocale } from '../whatsapp/types';

export type TwilioVoiceSayInput = {
  toE164: string;
  locale: WhatsappLocale;
  /** Full URL incl. delivery correlation query string */
  statusCallbackUrl?: string | null;
};

export type TwilioVoiceResult =
  | { ok: true; sid: string; status: string }
  | {
      ok: false;
      errorCode?: string;
      errorMessage: string;
      ambiguous?: boolean;
      retryable?: boolean;
      status?: number;
    };

type FetchFn = typeof fetch;

let fetchImpl: FetchFn = fetch;

export function setTwilioVoiceFetchForTests(fn: FetchFn | null): void {
  fetchImpl = fn ?? fetch;
}

const VOICE_MESSAGES: Record<WhatsappLocale, string> = {
  en: 'Hello, this is Gizra. You have a new incoming order. Please check your POS terminal.',
  he: 'שלום, מדברת גיזרא. התקבלה הזמנה חדשה. אנא בדקו את מסוף גיזרא POS.',
};

const TWIML_VOICE: Record<WhatsappLocale, { language: string; voice: string }> = {
  en: { language: 'en-US', voice: 'Polly.Joanna' },
  he: { language: 'he-IL', voice: 'Polly.Hila' },
};

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildPosEscalationVoiceTwiml(locale: WhatsappLocale): string {
  const text = VOICE_MESSAGES[locale] ?? VOICE_MESSAGES.he;
  const { language, voice } = TWIML_VOICE[locale] ?? TWIML_VOICE.he;
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say language="${language}" voice="${voice}">${escapeXml(text)}</Say></Response>`;
}

export async function placePosEscalationVoiceCall(input: TwilioVoiceSayInput): Promise<TwilioVoiceResult> {
  const sid = twilioAccountSid();
  const token = twilioAuthToken();
  const from = twilioVoiceFromE164();
  if (!sid || !token || !from) {
    return { ok: false, errorMessage: 'twilio_voice_credentials_missing' };
  }

  const to = input.toE164.startsWith('+') ? input.toE164 : `+${input.toE164}`;
  const twiml = buildPosEscalationVoiceTwiml(input.locale);

  const params = new URLSearchParams();
  params.set('To', to);
  params.set('From', from);
  params.set('Twiml', twiml);
  const callback = input.statusCallbackUrl?.trim() || twilioVoiceStatusCallbackUrl();
  if (callback) {
    params.set('StatusCallback', callback);
    params.set('StatusCallbackEvent', 'initiated ringing answered completed');
  }

  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  try {
    const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params,
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const code = body.code != null ? Number(body.code) : undefined;
      const ambiguousHttp = res.status === 502 || res.status === 503 || res.status === 504;
      return {
        ok: false,
        status: res.status,
        errorCode: body.code != null ? String(body.code) : undefined,
        errorMessage: String(body.message || `http_${res.status}`).slice(0, 500),
        ambiguous: ambiguousHttp,
        retryable: !ambiguousHttp && res.status >= 400 && res.status < 500,
      };
    }
    const callSid = String(body.sid || '').trim();
    if (!callSid) {
      return { ok: false, errorMessage: 'twilio_voice_missing_sid', ambiguous: true };
    }
    return {
      ok: true,
      sid: callSid,
      status: String(body.status || 'queued'),
    };
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    return { ok: false, errorMessage: msg, ambiguous: true };
  }
}

export function applyTwilioVoiceStatusToDelivery(input: {
  deliveryId?: string;
  attemptSeq?: number;
  token?: string;
  callSid: string;
  callStatus: string;
  errorCode?: string;
  errorMessage?: string;
}): Promise<void> {
  return import('../pos/escalation/deliveries').then((m) =>
    m.applyVoiceStatusCallback({
      deliveryId: input.deliveryId,
      attemptSeq: input.attemptSeq,
      token: input.token,
      callSid: input.callSid,
      callStatus: input.callStatus,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
    })
  );
}