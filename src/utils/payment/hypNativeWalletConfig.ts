import { getHyperPayConfig } from './hyperPayConfig';
import { isHypTestTerminalMasof } from './hypEmbedCheckoutConfig';

/** Native Google Pay / Apple Pay (Hyp Soft API + WalletToken) — no WebView. */
export function isHypNativeWalletCheckoutEnabled(): boolean {
  return process.env.HYP_NATIVE_WALLET_CHECKOUT === '1';
}

export type GooglePayEnvironment = 'TEST' | 'PRODUCTION';

export type NativeWalletClientConfig = {
  gateway: 'hyp';
  gateway_merchant_id: string;
  /** Flutter / Google Pay API: TEST | PRODUCTION */
  google_pay_environment: GooglePayEnvironment;
  allowed_auth_methods: ['CRYPTOGRAM_3DS'];
  allowed_card_networks: ('MASTERCARD' | 'VISA' | 'AMEX' | 'DISCOVER')[];
};

function resolveGooglePayEnvironment(masof: string): GooglePayEnvironment {
  const raw = process.env.HYP_GOOGLE_PAY_ENVIRONMENT?.trim().toUpperCase();
  if (raw === 'TEST' || raw === 'PRODUCTION') {
    return raw;
  }
  throw new Error(
    'HYP_GOOGLE_PAY_ENVIRONMENT must be TEST or PRODUCTION when HYP_NATIVE_WALLET_CHECKOUT=1'
  );
}

/**
 * Non-production: refuse native wallet on unknown production terminals unless explicitly allowed.
 */
export function assertNativeWalletTerminalAllowed(): void {
  if (!isHypNativeWalletCheckoutEnabled()) return;
  const { masof } = getHyperPayConfig();
  void resolveGooglePayEnvironment(masof);

  if (process.env.NODE_ENV === 'production') return;

  const allowedMasof =
    process.env.HYP_NATIVE_WALLET_ALLOWED_MASOF?.trim() ||
    process.env.HYP_EMBED_POC_ALLOWED_MASOF?.trim() ||
    '0010362018';
  if (isHypTestTerminalMasof(masof) || masof === allowedMasof) return;

  if (process.env.HYP_NATIVE_WALLET_SKIP_TERMINAL_GUARD === '1') return;

  throw new Error(
    `HYP native wallet refused: terminal ${masof} is not the documented test terminal (${allowedMasof}). ` +
      'Set HYP_NATIVE_WALLET_ALLOWED_MASOF or HYP_NATIVE_WALLET_SKIP_TERMINAL_GUARD=1 only for local dev.'
  );
}

export function buildNativeWalletClientConfig(): NativeWalletClientConfig {
  assertNativeWalletTerminalAllowed();
  const { masof } = getHyperPayConfig();
  return {
    gateway: 'hyp',
    gateway_merchant_id: masof,
    google_pay_environment: resolveGooglePayEnvironment(masof),
    allowed_auth_methods: ['CRYPTOGRAM_3DS'],
    allowed_card_networks: ['MASTERCARD', 'VISA', 'AMEX', 'DISCOVER'],
  };
}