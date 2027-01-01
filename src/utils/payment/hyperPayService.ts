import {
  getHyperPayConfig,
  HYP_CHECKOUT_COIN,
  HYP_SUCCESS_CCODES,
  HYP_UNKNOWN_ISRAELI_ID,
} from './hyperPayConfig';
import { hyperPayLog } from './hyperPayLogger';
import type { PaymentRequestRow } from './paymentRequestRepository';

function parseQueryBody(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const params = new URLSearchParams(body.trim());
  params.forEach((value, key) => {
    out[key.trim()] = value.trim();
  });
  return out;
}

export async function hyperPayCreateSignedCheckoutUrl(payment: PaymentRequestRow, urls: {
  successUrl: string;
  errorUrl: string;
}): Promise<string> {
  const { baseUrl, masof, passP, apiKey } = getHyperPayConfig();
  const payer = payment.payer_information ? JSON.parse(payment.payer_information) : {};
  const fullName = String(payer.name ?? 'Customer').trim();
  const nameParts = fullName.split(/\s+/);
  const firstName = nameParts[0] ?? 'Customer';
  const lastName = nameParts[1] ?? 'User';

  const params: Record<string, string> = {
    action: 'APISign',
    What: 'SIGN',
    KEY: apiKey,
    PassP: passP,
    Masof: masof,
    Order: payment.id,
    Info: `Payment ID: ${payment.id}`,
    Amount: String(payment.payment_amount),
    ClientName: firstName,
    ClientLName: lastName,
    UserId: HYP_UNKNOWN_ISRAELI_ID,
    email: String(payer.email ?? 'test@test.com'),
    phone: String(payer.phone ?? '9999999999'),
    Coin: HYP_CHECKOUT_COIN,
    UTF8: 'True',
    UTF8out: 'True',
    Sign: 'True',
    Template: '4',
    PageLang: 'HEB',
    SuccessUrl: urls.successUrl,
    ErrorUrl: urls.errorUrl,
  };

  const url = `${baseUrl}?${new URLSearchParams(params).toString()}`;
  hyperPayLog('apisign_request', {
    payment_id: payment.id,
    order_id: payment.attribute_id,
    amount: payment.payment_amount,
    attribute: payment.attribute,
    success_url: urls.successUrl,
    error_url: urls.errorUrl,
  });

  const response = await fetch(url, { method: 'GET' });
  const text = await response.text();
  const signedParams = parseQueryBody(text);

  hyperPayLog('apisign_response', {
    payment_id: payment.id,
    http_status: response.status,
    has_signature: Boolean(signedParams.signature),
    ccode: signedParams.CCode ?? signedParams.ccode ?? null,
    body_preview: text.slice(0, 400),
  });

  if (!signedParams.signature) {
    throw new Error('HyperPay did not return a signature');
  }

  return `${baseUrl}?${new URLSearchParams(signedParams).toString()}`;
}

export async function hyperPayVerifyCallback(responseData: Record<string, unknown>): Promise<boolean> {
  if (typeof responseData.Sign !== 'string' || !responseData.Sign.trim()) return false;

  const { baseUrl, masof, passP, apiKey } = getHyperPayConfig();
  const credentials = { action: 'APISign', What: 'VERIFY', Masof: masof, KEY: apiKey, PassP: passP };
  const params = new URLSearchParams(credentials);
  for (const [key, value] of Object.entries(responseData)) {
    // Keep terminal credentials and VERIFY mode server-controlled.
    if (Object.hasOwn(credentials, key)) continue;
    if (typeof value !== 'string' && typeof value !== 'number') return false;
    params.append(key, String(value));
  }

  const verifyUrl = `${baseUrl}?${params.toString()}`;
  const response = await fetch(verifyUrl, { method: 'GET', signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  const result = parseQueryBody(text);
  const ccode = (result.CCode ?? '').trim();
  const ok = response.ok && ccode === '0';
  hyperPayLog('verify_callback', {
    order: responseData.Order ?? null,
    hyp_ccode: responseData.CCode ?? null,
    verify_ccode: ccode || (result.CCode ?? null),
    verified: ok,
  });
  return ok;
}

export function isHyperPaySuccessCCode(ccode: unknown): boolean {
  return (HYP_SUCCESS_CCODES as readonly string[]).includes(String(ccode ?? ''));
}
