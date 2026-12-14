import { getPaymentPublicBaseUrl } from './hyperPayConfig';
import {
  isHypEmbedCheckoutEnabled,
} from './hypEmbedCheckoutConfig';
import { mintHypEmbedCheckoutSession } from './hypCheckoutEmbedSession';

const GATEWAY_ROUTE: Record<string, string> = {
  hyper_pay: '/payment/hyperpay/pay',
};

export type CheckoutMode = 'redirect' | 'embed';

export function buildRedirectLink(paymentMethod: string, paymentId: string): string {
  const route = GATEWAY_ROUTE[paymentMethod];
  if (!route) throw new Error(`Payment method ${paymentMethod} is not supported`);
  const base = getPaymentPublicBaseUrl();
  return `${base}${route}?payment_id=${paymentId}`;
}

export function buildEmbeddedCheckoutUrl(sessionToken: string): string {
  const base = getPaymentPublicBaseUrl();
  return `${base}/payment/hyperpay/embed?session=${encodeURIComponent(sessionToken)}`;
}

export type PaymentLinkApiBody = {
  redirect_link: string;
  payment_request_id: string;
  checkout_mode: CheckoutMode;
  amount?: number;
  order_id?: string;
  pending_order?: boolean;
  checkout_flow?: string;
  next_step?: string;
  idempotent_replay?: boolean;
  embedded_checkout_url?: string;
};

export function buildPaymentLinkApiResponse(params: {
  paymentMethod: string;
  paymentRequestId: string;
  userId: number;
  checkoutMode: CheckoutMode;
  orderId?: string;
  amount?: number;
  pendingOrder?: boolean;
  checkoutFlow?: string;
  nextStep?: string;
  idempotentReplay?: boolean;
}): PaymentLinkApiBody {
  const redirect_link = buildRedirectLink(params.paymentMethod, params.paymentRequestId);
  const body: PaymentLinkApiBody = {
    redirect_link,
    payment_request_id: params.paymentRequestId,
    checkout_mode: params.checkoutMode === 'embed' ? 'embed' : 'redirect',
  };

  if (params.amount != null) body.amount = params.amount;
  if (params.orderId) body.order_id = params.orderId;
  if (params.pendingOrder != null) body.pending_order = params.pendingOrder;
  if (params.checkoutFlow) body.checkout_flow = params.checkoutFlow;
  if (params.nextStep) body.next_step = params.nextStep;
  if (params.idempotentReplay) body.idempotent_replay = true;

  if (params.checkoutMode === 'embed' && isHypEmbedCheckoutEnabled()) {
    const session = mintHypEmbedCheckoutSession({
      paymentRequestId: params.paymentRequestId,
      userId: params.userId,
      orderId: params.orderId ?? null,
    });
    body.embedded_checkout_url = buildEmbeddedCheckoutUrl(session);
  }

  return body;
}

export function resolveCheckoutMode(
  requested: string | undefined,
  paymentPlatform: string
): CheckoutMode {
  const mode = (requested ?? 'redirect').trim().toLowerCase();
  if (mode === 'embed') return 'embed';
  if (mode !== 'redirect' && mode !== '') {
    throw new Error('Invalid checkout_mode');
  }
  void paymentPlatform;
  return 'redirect';
}