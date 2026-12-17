import { hyperPayVerifyCallback } from './hyperPayService';
import { hyperPayLog } from './hyperPayLogger';
import type { PaymentRequestRow } from './paymentRequestRepository';
import { validateHyperPayCallbackBinding } from './hypPaymentValidation';

/**
 * Soft wallet responses are authoritative for Id/Order/Amount/CCode when VERIFY is not available.
 * Hosted-page VERIFY (`What=VERIFY`) expects a callback Sign; Soft often omits it — do not call VERIFY without Sign.
 */
export type SoftWalletTrustLevel = 'verify_ok' | 'binding_only' | 'verify_failed';

export type SoftWalletValidationResult =
  | { ok: true; trust: SoftWalletTrustLevel }
  | { ok: false; httpStatus: number; message: string };

export function validateSoftWalletFinancialResponse(
  payment: PaymentRequestRow,
  hypParams: Record<string, unknown>
): SoftWalletValidationResult {
  const binding = validateHyperPayCallbackBinding(payment, hypParams);
  if (!binding.ok) {
    return { ok: false, httpStatus: binding.httpStatus, message: binding.reason };
  }
  return { ok: true, trust: 'binding_only' };
}

export async function resolveSoftWalletTrustLevel(
  hypParams: Record<string, unknown>
): Promise<SoftWalletTrustLevel> {
  const sign = hypParams.Sign != null ? String(hypParams.Sign).trim() : '';
  if (!sign) {
    hyperPayLog('soft_wallet_verify_skipped', {
      reason: 'missing_sign',
      order: hypParams.Order ?? null,
      hyp_id: hypParams.Id ?? null,
    });
    return 'binding_only';
  }
  const verified = await hyperPayVerifyCallback(hypParams);
  if (verified) return 'verify_ok';
  hyperPayLog('soft_wallet_verify_failed', {
    order: hypParams.Order ?? null,
    hyp_id: hypParams.Id ?? null,
  });
  return 'verify_failed';
}

/**
 * HYP limitation: without Sign, live VERIFY cannot be used. Reconciliation must use
 * payment_requests.transaction_id + hyp_native_wallet_attempts, admin tools, or Hyp support
 * for transaction lookup — no getTrans helper is documented in this integration.
 */
export const HYP_SOFT_VERIFY_LIMITATION_NOTE =
  'Soft API responses without Sign cannot use APISign VERIFY; rely on in-response binding checks and reconciliation.';