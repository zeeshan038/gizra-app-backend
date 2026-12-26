import { getHyperPayConfig, HYP_CHECKOUT_COIN } from './hyperPayConfig';
import { getNativeWalletHypMasof, getNativeWalletHypPassP } from './hypNativeWalletConfig';
import { hyperPayLog } from './hyperPayLogger';
import type { PaymentRequestRow } from './paymentRequestRepository';

/** Hyp `UserId` is the cardholder's Israeli ID, not our customer id. Hyp documents this value for "unknown". */
const HYP_UNKNOWN_ISRAELI_ID = '000000000';

export class HyperPaySoftWalletError extends Error {
  readonly code: 'timeout' | 'network' | 'invalid_response';
  /** The connection was never made, so HYP cannot have charged the card. */
  readonly neverSent: boolean;

  constructor(
    message: string,
    code: 'timeout' | 'network' | 'invalid_response',
    neverSent = false
  ) {
    super(message);
    this.name = 'HyperPaySoftWalletError';
    this.code = code;
    this.neverSent = neverSent;
  }
}

function parseQueryBody(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  const params = new URLSearchParams(body.trim());
  params.forEach((value, key) => {
    out[key.trim()] = value.trim();
  });
  return out;
}

/** Hyp Soft API charge with Google Pay / Apple Pay WalletToken (native integration). */
export async function hyperPaySoftWalletCharge(
  payment: PaymentRequestRow,
  walletTokenJson: string
): Promise<Record<string, string>> {
  const { baseUrl } = getHyperPayConfig();
  const masof = getNativeWalletHypMasof();
  const passP = getNativeWalletHypPassP();
  const payer = payment.payer_information ? JSON.parse(payment.payer_information) : {};
  const fullName = String(payer.name ?? 'Customer').trim();
  const nameParts = fullName.split(/\s+/);
  const firstName = nameParts[0] ?? 'Customer';
  const lastName = nameParts[1] ?? 'User';

  const params: Record<string, string> = {
    action: 'soft',
    Masof: masof,
    PassP: passP,
    Amount: String(payment.payment_amount),
    Coin: HYP_CHECKOUT_COIN,
    Order: payment.id,
    Info: `Gizra payment ${payment.id}`,
    Tash: '1',
    UserId: HYP_UNKNOWN_ISRAELI_ID,
    ClientName: firstName,
    ClientLName: lastName,
    email: String(payer.email ?? 'noemail@gizra.app'),
    phone: String(payer.phone ?? '0500000000'),
    UTF8: 'True',
    UTF8out: 'True',
    J5: 'False',
    MoreData: 'True',
    // Single encoding: WalletToken is the raw JSON string; URLSearchParams applies HTTP query encoding once.
    WalletToken: walletTokenJson,
  };

  const url = `${baseUrl}?${new URLSearchParams(params).toString()}`;
  hyperPayLog('soft_wallet_request', {
    payment_id: payment.id,
    amount: payment.payment_amount,
    token_bytes: walletTokenJson.length,
  });

  let response: Response;
  try {
    response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(90_000) });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const timeout =
      e instanceof Error &&
      (e.name === 'TimeoutError' || e.name === 'AbortError' || msg.toLowerCase().includes('timeout'));
    throw new HyperPaySoftWalletError(
      timeout ? 'HyperPay Soft wallet request timed out' : `HyperPay Soft wallet network error: ${msg}`,
      timeout ? 'timeout' : 'network',
      ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes((e as any)?.cause?.code)
    );
  }
  const text = await response.text();
  const result = parseQueryBody(text);

  // Allowlist only: the raw body carries contact, ID and card details.
  hyperPayLog('soft_wallet_response', {
    payment_id: payment.id,
    http_status: response.status,
    ccode: result.CCode ?? result.ccode ?? null,
    hyp_id: result.Id ?? null,
    err_msg: (result.errMsg ?? result.ErrMsg)?.slice(0, 200) ?? null,
    body_bytes: text.length,
  });

  if (!result.CCode && !result.ccode && !result.Id) {
    throw new HyperPaySoftWalletError(
      'HyperPay Soft wallet returned an unreadable response',
      'invalid_response'
    );
  }

  return result;
}

export function softResponseToHypParams(soft: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(soft)) {
    out[k] = v;
  }
  return out;
}