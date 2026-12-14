import { Request, Response } from 'express';
import { getPaymentPublicBaseUrl } from '../../utils/payment/hyperPayConfig';
import {
  assertHypEmbedPocSafeTerminal,
  isHypEmbedCheckoutEnabled,
} from '../../utils/payment/hypEmbedCheckoutConfig';

/**
 * Development-only helper page — does not create payments.
 * @Route GET /payment/hyperpay/embed-dev-launcher
 */
export const hyperPayEmbedDevLauncher = (_req: Request, res: Response): void => {
  if (process.env.NODE_ENV === 'production') {
    res.status(404).type('text/plain').send('Not found');
    return;
  }
  if (!isHypEmbedCheckoutEnabled()) {
    res
      .status(503)
      .type('html')
      .send(
        '<p>Set <code>HYP_EMBED_CHECKOUT=1</code> and restart the backend.</p>'
      );
    return;
  }

  try {
    assertHypEmbedPocSafeTerminal();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    res.status(403).type('html').send(`<pre>${msg}</pre>`);
    return;
  }

  const base = getPaymentPublicBaseUrl();
  const api = `${base}/api`;

  res.status(200).type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>HYP embed dev launcher</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; line-height: 1.5; }
    code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; }
    ol li { margin-bottom: 0.5rem; }
    textarea { width: 100%; min-height: 120px; font-family: ui-monospace, monospace; font-size: 12px; }
  </style>
</head>
<body>
  <h1>HYP embedded checkout — dev POC</h1>
  <p><strong>Test terminal only.</strong> Use customer JWT from login; do not use production credentials.</p>
  <ol>
    <li>Enable <code>HYP_EMBED_CHECKOUT=1</code> on this server.</li>
    <li><code>POST ${api}/consumer/order/generate-payment-link</code> with <code>checkout_mode: "embed"</code>, checkout body, <code>payment_method: "hyper_pay"</code>, <code>callback</code>, <code>payment_platform: "app"</code>.</li>
    <li>Open <code>embedded_checkout_url</code> from the response (browser or WebView).</li>
    <li>Poll <code>GET ${api}/consumer/order/payment-status?payment_request_id=…</code> with the same Bearer token.</li>
    <li>Confirm <code>payment_status: confirmed</code> and outbox via admin tools / DB.</li>
  </ol>
  <p>Or run: <code>npm run test:hyp-embed-checkout</code> and <code>npm run test:hyp-embed-poc</code>.</p>
  <h2>Paste generate-payment-link response</h2>
  <textarea id="json" placeholder='{"embedded_checkout_url":"..."}'></textarea>
  <p><button type="button" id="open">Open embedded checkout</button></p>
  <script>
    document.getElementById('open').onclick = function () {
      try {
        var o = JSON.parse(document.getElementById('json').value || '{}');
        if (!o.embedded_checkout_url) { alert('embedded_checkout_url missing'); return; }
        window.open(o.embedded_checkout_url, '_blank', 'noopener');
      } catch (e) { alert('Invalid JSON'); }
    };
  </script>
</body>
</html>`);
};