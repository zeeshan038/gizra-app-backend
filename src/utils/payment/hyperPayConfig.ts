export const HYP_SUCCESS_CCODES = ['0', '600', '700', '800'] as const;

export const HYP_CHECKOUT_COIN = '1'; // ILS, set by the backend when signing every checkout.

/** Currency for `HYP_CHECKOUT_COIN`. */
export const HYP_CHECKOUT_CURRENCY = 'ILS';

/** Hyp `UserId` is the cardholder's Israeli ID, not our customer id. Hyp documents this value for "unknown". */
export const HYP_UNKNOWN_ISRAELI_ID = '000000000';

export function getHyperPayConfig() {
  const baseUrl = (process.env.HYP_BASE_URL ?? 'https://pay.hyp.co.il/p/').replace(/\/?$/, '/');
  const masof = process.env.HYP_MASOF ?? '';
  const passP = process.env.HYP_PASSP ?? '';
  const apiKey = process.env.HYP_API_KEY ?? '';

  if (!masof || !passP || !apiKey) {
    throw new Error('HyperPay is not configured (HYP_MASOF, HYP_PASSP, HYP_API_KEY)');
  }

  return { baseUrl, masof, passP, apiKey };
}

/** Public origin for SuccessUrl / ErrorUrl / redirect_link (no trailing slash). */
export function getPaymentPublicBaseUrl(): string {
  const errorMessage = 'Set API_PUBLIC_URL to the public HTTP(S) origin of this backend for HyperPay';
  let url: URL;
  try {
    url = new URL(process.env.API_PUBLIC_URL?.trim() ?? '');
  } catch {
    throw new Error(errorMessage);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(errorMessage);
  }
  return url.origin;
}
