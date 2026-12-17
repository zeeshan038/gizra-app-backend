import { getHyperPayConfig } from './hyperPayConfig';
import { isHypTestTerminalMasof } from './hypEmbedCheckoutConfig';

/** Native Google Pay / Apple Pay (Hyp Soft API + WalletToken) — no WebView. */
export function isHypNativeWalletCheckoutEnabled(): boolean {
  return process.env.HYP_NATIVE_WALLET_CHECKOUT === '1';
}

export type NativeWalletClientConfig = {
  gateway: 'hyp';
  gateway_merchant_id: string;
  /** Flutter / Google Pay API: TEST | PRODUCTION */
  google_pay_environment: 'TEST' | 'PRODUCTION';
  allowed_auth_methods: ['CRYPTOGRAM_3DS'];
  allowed_card_networks: ('MASTERCARD' | 'VISA' | 'AMEX' | 'DISCOVER')[];
};

export function buildNativeWalletClientConfig(): NativeWalletClientConfig {
  const { masof } = getHyperPayConfig();
  const test =
    process.env.POS_API_ENV === 'sandbox' ||
    isHypTestTerminalMasof(masof) ||
    masof.startsWith('00100');
  return {
    gateway: 'hyp',
    gateway_merchant_id: masof,
    google_pay_environment: test ? 'TEST' : 'PRODUCTION',
    allowed_auth_methods: ['CRYPTOGRAM_3DS'],
    allowed_card_networks: ['MASTERCARD', 'VISA', 'AMEX', 'DISCOVER'],
  };
}