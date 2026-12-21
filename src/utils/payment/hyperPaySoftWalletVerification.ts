import { hyperPayVerifyCallback } from './hyperPayService';
import { hyperPayLog } from './hyperPayLogger';
import type { PaymentRequestRow } from './paymentRequestRepository';
import {
  isHyperPayFinancialSuccessCCode,
  validateHyperPayCallbackBinding,
} from './hypPaymentValidation';
import { getNativeWalletHypMasof } from './hypNativeWalletConfig';

/**
 * Soft wallet responses are authoritative for Id/Order/Amount/CCode when VERIFY is not available.
 * Hosted-page VERIFY (`What=VERIFY`) expects a callback Sign; Soft often omits it — do not call VERIFY without Sign.
 */
export type SoftWalletTrustLevel = 'verify_ok' | 'binding_only' | 'verify_failed';

export type SoftWalletValidationResult =
  | { ok: true; trust: SoftWalletTrustLevel }
  | {
      ok: false;
      /** When Hyp may have captured funds despite an incomplete response — keep checkout blocked. */
      disposition: 'failed' | 'unresolved';
      httpStatus: number;
      message: string;
    };

const AMBIGUOUS_BINDING_REASONS = [
  'Missing gateway transaction Id',
  'Missing or invalid payment amount',
  'Payment amount mismatch',
  'Missing HYP Order reference',
] as const;

function dispositionForBindingFailure(reason: string, httpStatus: number): 'failed' | 'unresolved' {
  if (AMBIGUOUS_BINDING_REASONS.some((r) => reason === r || reason.includes(r))) {
    return 'unresolved';
  }
  if (httpStatus === 402) return 'failed';
  return 'failed';
}

/**
 * Validates Soft API financial success per Hyp native integration:
 * - `Sign` optional (VERIFY only when present).
 * - `Order` may be omitted — caller should set `hypParams.Order` from payment id before validating.
 * - `Masof` optional — enforced only when Hyp includes it in the response.
 */
export function validateSoftWalletFinancialResponse(
  payment: PaymentRequestRow,
  hypParams: Record<string, unknown>
): SoftWalletValidationResult {
  const ccode = hypParams.CCode ?? hypParams.ccode;
  if (ccode != null && isHyperPayFinancialSuccessCCode(ccode)) {
    const binding = validateHyperPayCallbackBinding(payment, hypParams, {
      expectedMasof: getNativeWalletHypMasof(),
    });
    if (!binding.ok) {
      return {
        ok: false,
        disposition: dispositionForBindingFailure(binding.reason, binding.httpStatus),
        httpStatus: binding.httpStatus,
        message: binding.reason,
      };
    }
    return { ok: true, trust: 'binding_only' };
  }

  const binding = validateHyperPayCallbackBinding(payment, hypParams, {
    expectedMasof: getNativeWalletHypMasof(),
  });
  if (!binding.ok) {
    return {
      ok: false,
      disposition: dispositionForBindingFailure(binding.reason, binding.httpStatus),
      httpStatus: binding.httpStatus,
      message: binding.reason,
    };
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
 * HYP limitation: no documented transaction-status query for Soft wallet in this integration.
 * Use admin native-wallet tools + Hyp support when checkout remains blocked on `unresolved`.
 */
export const HYP_SOFT_TRANSACTION_LOOKUP_AVAILABLE = false;

export const HYP_SOFT_VERIFY_LIMITATION_NOTE =
  'Soft API responses without Sign cannot use APISign VERIFY; no automated Hyp txn lookup is available — use admin native-wallet reconciliation.';