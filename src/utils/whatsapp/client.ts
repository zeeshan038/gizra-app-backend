import {
  twilioAccountSid,
  twilioAuthToken,
  twilioStatusCallbackUrl,
  twilioWhatsappFrom,
} from './config';

export type TwilioSendTemplateInput = {
  toWhatsapp: string;
  contentSid: string;
  /** Content Variables keyed "1","2",… */
  variables: Record<string, string>;
  mediaUrl?: string | null;
};

export type TwilioSendResult =
  | { ok: true; sid: string; status: string }
  | { ok: false; errorCode?: string; errorMessage: string; status?: number };

type FetchFn = typeof fetch;
let fetchImpl: FetchFn = fetch;

export function setTwilioWhatsappFetchForTests(fn: FetchFn | null): void {
  fetchImpl = fn ?? fetch;
}

/**
 * Send an approved Content template via Twilio Messages API.
 */
export async function sendTwilioContentTemplate(
  input: TwilioSendTemplateInput
): Promise<TwilioSendResult> {
  const sid = twilioAccountSid();
  const token = twilioAuthToken();
  const from = twilioWhatsappFrom();
  if (!sid || !token || !from) {
    return { ok: false, errorMessage: 'twilio_credentials_missing' };
  }

  const params = new URLSearchParams();
  params.set('To', input.toWhatsapp);
  params.set('From', from);
  params.set('ContentSid', input.contentSid);
  params.set('ContentVariables', JSON.stringify(input.variables));

  const callback = twilioStatusCallbackUrl();
  if (callback) params.set('StatusCallback', callback);

  // Optional media — only when Twilio template supports it / verified by client
  if (input.mediaUrl?.trim() && process.env.TWILIO_WHATSAPP_MEDIA_ENABLED === '1') {
    params.append('MediaUrl', input.mediaUrl.trim());
  }

  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  try {
    const res = await fetchImpl(
      `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
      }
    );
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        errorCode: body.code != null ? String(body.code) : undefined,
        errorMessage: String(body.message || body.error_message || `http_${res.status}`).slice(
          0,
          500
        ),
      };
    }
    return {
      ok: true,
      sid: String(body.sid || ''),
      status: String(body.status || 'queued'),
    };
  } catch (err) {
    return {
      ok: false,
      errorMessage: (err instanceof Error ? err.message : String(err)).slice(0, 500),
    };
  }
}
