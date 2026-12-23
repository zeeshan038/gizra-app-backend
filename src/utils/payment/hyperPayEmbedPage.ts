import { hypApplePayIntegrationScriptUrl } from './hypEmbedCheckoutConfig';

// Export the CSP for the merchant-hosted embed parent page (Hyp Pay + CreditGuard per Hyp docs).
export function hyperPayEmbedContentSecurityPolicy(): string {
  const hypFrame = `https://pay.hyp.co.il https://*.creditguard.co.il`;
  const scriptExtra = hypApplePayIntegrationScriptUrl();
  const scriptSrc = scriptExtra
    ? `'self' ${hypFrame} ${scriptExtra}`
    : `'self' ${hypFrame}`;
  return [
    "default-src 'self'",
    `frame-src 'self' ${hypFrame}`,
    `child-src 'self' ${hypFrame}`,
    `connect-src 'self' ${hypFrame}`,
    `img-src 'self' ${hypFrame} data:`,
    `style-src 'self' 'unsafe-inline'`,
    `script-src ${scriptSrc}`,
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderHyperPayEmbedHtml(params: {
  iframeSrc: string;
  paymentRequestId: string;
  amount: number;
  currencyCode: string;
}): string {
  const iframeSrc = escapeHtml(params.iframeSrc);
  const appleScript = hypApplePayIntegrationScriptUrl();
  const appleScriptTag = appleScript
    ? `<script src="${escapeHtml(appleScript)}" defer></script>`
    : '';

  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="referrer" content="no-referrer">
  <title>תשלום מאובטח</title>
  ${appleScriptTag}
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, "Segoe UI", Arial, sans-serif;
      background: #f4f6f8;
      color: #1a1a1a;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      position: relative;
    }
    header {
      padding: 12px 16px;
      background: #fff;
      border-bottom: 1px solid #e2e8f0;
      text-align: center;
      font-size: 1rem;
      font-weight: 600;
    }
    .amount {
      font-size: 0.875rem;
      color: #475569;
      margin-top: 4px;
      font-weight: 400;
    }
    #err {
      padding: 24px 16px;
      text-align: center;
      color: #b00020;
      display: none;
    }
    #frame-wrap {
      flex: 1;
      display: flex;
      min-height: calc(100vh - 52px);
      padding: 0;
    }
    #hyp-payment-iframe {
      flex: 1;
      width: 100%;
      min-height: 65vh;
      border: 0;
      border-radius: 8px;
      background: #fff;
      box-shadow: 0 1px 4px rgba(0,0,0,.08);
    }
  </style>
</head>
<body>
  <header>
    תשלום מאובטח
    <div class="amount">${escapeHtml(String(params.amount))} ${escapeHtml(params.currencyCode)}</div>
  </header>
  <div id="err" role="alert"></div>
  <div id="frame-wrap">
    <iframe
      id="hyp-payment-iframe"
      title="תשלום בכרטיס אשראי"
      src="${iframeSrc}"
      allow="payment"
      allowpaymentrequest
      referrerpolicy="no-referrer"
    ></iframe>
  </div>
  <script>
    (function () {
      var iframe = document.getElementById('hyp-payment-iframe');
      var err = document.getElementById('err');
      iframe.addEventListener('error', function () {
        err.style.display = 'block';
        err.textContent = 'לא ניתן לטעון את דף התשלום. נסו שוב מאוחר יותר.';
      });
      // Payment result page rendered inside the iframe cannot navigate to gizra://
      // itself (blocked by this page's frame-src CSP), so it posts the deep link up
      // here instead. Validate origin, source (must be our own iframe) and payload
      // shape before trusting it, then perform the redirect from this top-level page.
      window.addEventListener('message', function (event) {
        if (event.origin !== window.location.origin) return;
        if (event.source !== iframe.contentWindow) return;
        var data = event.data;
        if (!data || typeof data !== 'object' || data.type !== 'HYP_PAYMENT_REDIRECT') return;
        var url = data.url;
        if (typeof url !== 'string' || url.indexOf('gizra://') !== 0) return;
        window.location.href = url;
      });
    })();
  </script>
</body>
</html>`;
}

export function renderHyperPayEmbedErrorHtml(message: string, httpHint?: number): string {
  const safe = escapeHtml(message);
  const code = httpHint ? ` (${httpHint})` : '';
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>שגיאת תשלום</title>
  <style>
    body { font-family: system-ui, sans-serif; text-align: center; padding: 2rem; background: #fff8f8; }
    h2 { color: #b00020; font-size: 1.1rem; }
  </style>
</head>
<body>
  <h2>לא ניתן להציג את דף התשלום${escapeHtml(code)}</h2>
  <p>${safe}</p>
  <p>חזרו לאפליקציה ונסו שוב, או פנו לתמיכה.</p>
</body>
</html>`;
}