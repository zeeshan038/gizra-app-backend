/**
 * Prints dev POC steps and verifies terminal guard + feature flag.
 * Does not perform live HYP charges.
 */
import { isHypEmbedCheckoutEnabled, assertHypEmbedPocSafeTerminal } from '../src/utils/payment/hypEmbedCheckoutConfig';
import { getPaymentPublicBaseUrl } from '../src/utils/payment/hyperPayConfig';

function main() {
  if (!isHypEmbedCheckoutEnabled()) {
    console.error('Set HYP_EMBED_CHECKOUT=1 in .env and restart the backend.');
    process.exitCode = 1;
    return;
  }

  try {
    assertHypEmbedPocSafeTerminal();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
    return;
  }

  const base = getPaymentPublicBaseUrl();
  console.log(`
HYP embedded checkout — manual POC (no charge initiated by this script)

1. Login as test customer → Bearer JWT
2. POST ${base}/api/consumer/order/generate-payment-link
   Body: full checkout JSON + payment_method hyper_pay, callback gizra://payment-result,
         payment_platform app, checkout_mode embed
   Header: Idempotency-Key: <new-uuid>
3. Open embedded_checkout_url in browser/WebView
4. Complete HYP test card only when you have approved test card details from HYP
5. Poll GET ${base}/api/consumer/order/payment-status?payment_request_id=<uuid>
6. Expect payment_status confirmed when pending_order flow is enabled

Dev launcher (optional): set HYP_EMBED_DEV_LAUNCHER=1
   → ${base}/payment/hyperpay/embed-dev-launcher

Automated: npm run test:hyp-embed-checkout
`);
}

main();