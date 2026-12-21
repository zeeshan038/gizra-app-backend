import { Request, Response } from 'express';
import fs from 'fs';
import { isHypEmbedCheckoutEnabled, hypApplePayDomainAssociationPath } from '../../utils/payment/hypEmbedCheckoutConfig';
import { verifyHypEmbedCheckoutSession } from '../../utils/payment/hypCheckoutEmbedSession';
import {
  createSignedCheckoutUrlForPayment,
  validatePaymentForEmbedAccess,
} from '../../utils/payment/hyperPayCheckoutResolve';
import {
  hyperPayEmbedContentSecurityPolicy,
  renderHyperPayEmbedErrorHtml,
  renderHyperPayEmbedHtml,
} from '../../utils/payment/hyperPayEmbedPage';
import { hyperPayLog } from '../../utils/payment/hyperPayLogger';

function applyEmbedSecurityHeaders(res: Response): void {
  res.setHeader('Content-Security-Policy', hyperPayEmbedContentSecurityPolicy());
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
}

/**
 * @Route GET /payment/hyperpay/embed
 */
export const hyperPayEmbed = async (req: Request, res: Response): Promise<any> => {
  applyEmbedSecurityHeaders(res);

  if (!isHypEmbedCheckoutEnabled()) {
    return res
      .status(404)
      .type('html')
      .send(renderHyperPayEmbedErrorHtml('Embedded checkout is not enabled', 404));
  }

  const sessionToken = String(req.query.session ?? '').trim();
  if (!sessionToken) {
    return res
      .status(400)
      .type('html')
      .send(renderHyperPayEmbedErrorHtml('Missing checkout session', 400));
  }

  const verified = verifyHypEmbedCheckoutSession(sessionToken);
  if (!verified.ok) {
    hyperPayLog('embed_session_invalid', { reason: verified.message, http: verified.httpStatus });
    return res
      .status(verified.httpStatus)
      .type('html')
      .send(renderHyperPayEmbedErrorHtml(verified.message, verified.httpStatus));
  }

  const { claims } = verified;
  hyperPayLog('embed_incoming', {
    payment_id: claims.pr,
    user_id: claims.uid,
    order_id: claims.oid ?? null,
  });

  const access = await validatePaymentForEmbedAccess({
    paymentRequestId: claims.pr,
    userId: claims.uid,
  });
  if (!access.ok) {
    hyperPayLog('embed_access_denied', {
      payment_id: claims.pr,
      code: access.code,
    });
    return res
      .status(access.httpStatus)
      .type('html')
      .send(renderHyperPayEmbedErrorHtml(access.message, access.httpStatus));
  }

  try {
    const iframeSrc = await createSignedCheckoutUrlForPayment(access.payment);
    hyperPayLog('embed_render', {
      payment_id: access.payment.id,
      amount: access.payment.payment_amount,
    });
    const html = renderHyperPayEmbedHtml({
      iframeSrc,
      paymentRequestId: access.payment.id,
      amount: access.payment.payment_amount,
      currencyCode: access.payment.currency_code || 'ILS',
    });
    return res.status(200).type('html').send(html);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Could not start payment';
    hyperPayLog('embed_error', { payment_id: claims.pr, error: msg });
    return res.status(500).type('html').send(renderHyperPayEmbedErrorHtml(msg, 500));
  }
};

/**
 * Apple Pay domain verification file when HYP_APPLE_PAY_DOMAIN_ASSOCIATION_PATH is set.
 * @Route GET /.well-known/apple-developer-merchantid-domain-association
 */
export const serveApplePayDomainAssociation = (req: Request, res: Response): void => {
  const filePath = hypApplePayDomainAssociationPath();
  if (!filePath) {
    res.status(404).type('text/plain').send('Not configured');
    return;
  }
  try {
    const body = fs.readFileSync(filePath);
    res
      .status(200)
      .type('application/octet-stream')
      .setHeader('Cache-Control', 'public, max-age=3600')
      .send(body);
  } catch {
    res.status(404).type('text/plain').send('Not found');
  }
  void req;
};