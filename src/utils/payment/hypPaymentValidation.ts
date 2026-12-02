import { getHyperPayConfig } from './hyperPayConfig';
import type { PaymentRequestRow } from './paymentRequestRepository';

const AMOUNT_TOLERANCE = 0.02;

/** Financial capture success codes — default HYP `0` only unless extended via env. */
export function hypFinancialSuccessCCodes(): readonly string[] {
  const raw = process.env.HYP_FINANCIAL_SUCCESS_CCODES?.trim();
  if (raw) {
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
  }
  return ['0'];
}

export function isHyperPayFinancialSuccessCCode(ccode: unknown): boolean {
  return hypFinancialSuccessCCodes().includes(String(ccode ?? ''));
}

export type HypCallbackValidationResult =
  | { ok: true }
  | { ok: false; reason: string; httpStatus: number };

export function validateHyperPayCallbackBinding(
  payment: PaymentRequestRow,
  hypParams: Record<string, unknown>
): HypCallbackValidationResult {
  const orderRef = hypParams.Order ?? hypParams.order;
  if (orderRef == null || String(orderRef).trim() === '') {
    return { ok: false, reason: 'Missing HYP Order reference', httpStatus: 400 };
  }
  if (String(orderRef).trim() !== payment.id) {
    return { ok: false, reason: 'HYP Order does not match payment request', httpStatus: 400 };
  }

  const txnId = hypParams.Id ?? hypParams.id;
  if (txnId == null || String(txnId).trim() === '') {
    return { ok: false, reason: 'Missing gateway transaction Id', httpStatus: 400 };
  }

  const { masof } = getHyperPayConfig();
  const hypMasof = hypParams.Masof != null ? String(hypParams.Masof).trim() : '';
  if (!hypMasof || hypMasof !== masof) {
    return { ok: false, reason: 'Merchant identity mismatch', httpStatus: 400 };
  }

  const hypAmount = hypParams.Amount != null ? Number(hypParams.Amount) : NaN;
  if (!Number.isFinite(hypAmount)) {
    return { ok: false, reason: 'Missing or invalid payment amount', httpStatus: 400 };
  }
  if (Math.abs(hypAmount - payment.payment_amount) > AMOUNT_TOLERANCE) {
    return { ok: false, reason: 'Payment amount mismatch', httpStatus: 400 };
  }

  const coin = hypParams.Coin != null ? String(hypParams.Coin).trim() : '';
  const expectedIls = payment.currency_code.toUpperCase() === 'ILS' || payment.currency_code === 'USD';
  if (expectedIls && coin && coin !== '1') {
    return { ok: false, reason: 'Currency coin mismatch', httpStatus: 400 };
  }

  if (!isHyperPayFinancialSuccessCCode(hypParams.CCode)) {
    return { ok: false, reason: 'Gateway status is not a financial success code', httpStatus: 402 };
  }

  return { ok: true };
}