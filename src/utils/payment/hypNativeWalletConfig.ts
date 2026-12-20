import { getHyperPayConfig } from './hyperPayConfig';
import { isHypTestTerminalMasof } from './hypEmbedCheckoutConfig';

/** Native Google Pay / Apple Pay (Hyp Soft API + WalletToken) — no WebView. */
export function isHypNativeWalletCheckoutEnabled(): boolean {
  return process.env.HYP_NATIVE_WALLET_CHECKOUT === '1';
}

export type GooglePayEnvironment = 'TEST' | 'PRODUCTION';

export type NativeWalletClientConfig = {
  gateway: 'hyp';
  /** Hyp terminal (masof) — must match Soft API charge and Google Pay gatewayMerchantId. */
  gateway_merchant_id: string;
  /** Google Pay & Wallet Console merchant id (merchantInfo.merchantId), not Hyp masof. */
  google_merchant_id: string;
  /** Flutter / Google Pay API: TEST | PRODUCTION */
  google_pay_environment: GooglePayEnvironment;
  allowed_auth_methods: ['CRYPTOGRAM_3DS'];
  allowed_card_networks: ('MASTERCARD' | 'VISA' | 'AMEX' | 'DISCOVER')[];
};

function resolveGooglePayEnvironment(): GooglePayEnvironment {
  const raw = process.env.HYP_GOOGLE_PAY_ENVIRONMENT?.trim().toUpperCase();
  if (raw === 'TEST' || raw === 'PRODUCTION') {
    return raw;
  }
  throw new Error(
    'HYP_GOOGLE_PAY_ENVIRONMENT must be TEST or PRODUCTION when HYP_NATIVE_WALLET_CHECKOUT=1'
  );
}

export function resolveGoogleMerchantId(): string {
  const id = process.env.HYP_GOOGLE_MERCHANT_ID?.trim();
  if (!id) {
    throw new Error(
      'HYP_GOOGLE_MERCHANT_ID is required when HYP_NATIVE_WALLET_CHECKOUT=1 (Google Pay & Wallet Console merchant id)'
    );
  }
  return id;
}

/**
 * Hyp terminal for native wallet (Google gatewayMerchantId + Soft API Masof).
 * Defaults to HYP_MASOF; set HYP_NATIVE_WALLET_MASOF when hosted checkout uses a test terminal
 * but wallet tokens must target the production (or dedicated wallet) terminal.
 */
export function getNativeWalletHypMasof(): string {
  const override = process.env.HYP_NATIVE_WALLET_MASOF?.trim();
  if (override) return override;
  return getHyperPayConfig().masof;
}

/** PassP for native Soft API — may differ per terminal when HYP_NATIVE_WALLET_MASOF is set. */
export function getNativeWalletHypPassP(): string {
  const override = process.env.HYP_NATIVE_WALLET_PASSP?.trim();
  if (override) return override;
  return getHyperPayConfig().passP;
}

/**
 * Non-production: refuse native wallet on unknown terminals unless explicitly allowed.
 */
export function assertNativeWalletTerminalAllowed(): void {
  if (!isHypNativeWalletCheckoutEnabled()) return;
  const masof = getNativeWalletHypMasof();
  void resolveGooglePayEnvironment();
  void resolveGoogleMerchantId();

  const gpayEnv = resolveGooglePayEnvironment();
  if (gpayEnv === 'PRODUCTION' && isHypTestTerminalMasof(masof)) {
    throw new Error(
      `HYP native wallet: google_pay_environment is PRODUCTION but gateway_merchant_id ${masof} is a test terminal. ` +
        'Set HYP_NATIVE_WALLET_MASOF to your production Hyp terminal.'
    );
  }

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
  const masof = getNativeWalletHypMasof();
  return {
    gateway: 'hyp',
    gateway_merchant_id: masof,
    google_merchant_id: resolveGoogleMerchantId(),
    google_pay_environment: resolveGooglePayEnvironment(),
    allowed_auth_methods: ['CRYPTOGRAM_3DS'],
    allowed_card_networks: ['MASTERCARD', 'VISA', 'AMEX', 'DISCOVER'],
  };
}