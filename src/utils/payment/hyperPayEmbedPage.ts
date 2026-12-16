import { hypApplePayIntegrationScriptUrl } from './hypEmbedCheckoutConfig';

/** CSP for the merchant-hosted embed parent page (Hyp Pay + CreditGuard per Hyp docs). */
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
    #load, #err {
      padding: 24px 16px;
      text-align: center;
    }
  #load {
      position: absolute;
      left: 0;
      right: 0;
      top: 56px;
      bottom: 0;
      z-index: 2;
      background: #f4f6f8;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    #err { color: #b00020; display: none; }
    #frame-wrap {
      flex: 1;
      display: flex;
      min-height: 70vh;
      padding: 8px;
      position: relative;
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
    .spinner {
      width: 36px;
      height: 36px;
      margin: 16px auto;
      border: 3px solid #e2e8f0;
      border-top-color: #2563eb;
      border-radius: 50%;
      animation: spin .8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <header>
    תשלום מאובטח
    <div class="amount">${escapeHtml(String(params.amount))} ${escapeHtml(params.currencyCode)}</div>
  </header>
  <div id="load"><div class="spinner"></div><p>טוען דף תשלום…</p></div>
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
      var load = document.getElementById('load');
      var wrap = document.getElementById('frame-wrap');
      var err = document.getElementById('err');
      function hideLoader() {
        load.style.display = 'none';
      }
      iframe.addEventListener('load', hideLoader);
      iframe.addEventListener('error', function () {
        hideLoader();
        err.style.display = 'block';
        err.textContent = 'לא ניתן לטעון את דף התשלום. נסו שוב מאוחר יותר.';
      });
      // Android WebView may not load iframes inside hidden containers; overlay hides instead.
      setTimeout(hideLoader, 45000);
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