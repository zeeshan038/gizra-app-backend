import { getPaymentPublicBaseUrl } from './hyperPayConfig';
import { hyperPayCreateSignedCheckoutUrl } from './hyperPayService';
import {
  findPaymentRequestById,
  findUnpaidPaymentRequest,
  type PaymentRequestRow,
} from './paymentRequestRepository';
import prisma from '../../config/database';
import { isLinkedOrderAlreadyPaid } from './hypPaymentRetry';
import { reserveHostedChargeChannel } from './hypNativeWalletAttempt';

export type EmbedPaymentValidationResult =
  | { ok: true; payment: PaymentRequestRow }
  | {
      ok: false;
      httpStatus: number;
      message: string;
      code: 'not_found' | 'paid' | 'superseded' | 'forbidden';
    };

export async function findPaymentSuperseded(paymentRequestId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ superseded_at: Date | null }>>`
    SELECT superseded_at FROM payment_requests WHERE id = ${paymentRequestId} LIMIT 1
  `;
  return Boolean(rows[0]?.superseded_at);
}

export async function validatePaymentForEmbedAccess(params: {
  paymentRequestId: string;
  userId: number;
}): Promise<EmbedPaymentValidationResult> {
  const id = params.paymentRequestId.trim();
  const payment = await findPaymentRequestById(id);
  if (!payment) {
    return { ok: false, httpStatus: 404, message: 'Payment not found', code: 'not_found' };
  }
  if (payment.payer_id !== String(params.userId)) {
    return {
      ok: false,
      httpStatus: 403,
      message: 'Payment does not belong to this customer',
      code: 'forbidden',
    };
  }
  if (await findPaymentSuperseded(id)) {
    return {
      ok: false,
      httpStatus: 410,
      message: 'Payment session is no longer valid',
      code: 'superseded',
    };
  }
  if (payment.is_paid || (await isLinkedOrderAlreadyPaid(id))) {
    return {
      ok: false,
      httpStatus: 409,
      message: 'Payment already completed',
      code: 'paid',
    };
  }
  return { ok: true, payment };
}

async function restaurantIdForPayment(payment: PaymentRequestRow): Promise<number | null> {
  // Other attributes (e.g. wallet_payments) hold ids that are not order ids.
  if (payment.attribute !== 'order' || !payment.attribute_id) return null;
  try {
    const order = await prisma.orders.findUnique({
      where: { id: BigInt(payment.attribute_id) },
      select: { restaurant_id: true },
    });
    return order?.restaurant_id != null ? Number(order.restaurant_id) : null;
  } catch {
    return null;
  }
}

export async function createSignedCheckoutUrlForPayment(
  payment: PaymentRequestRow
): Promise<string> {
  const { sandboxDigitalPaymentBlockReason } = await import('../pos/sandbox/partnerSandboxIsolation');
  const restaurantId = await restaurantIdForPayment(payment);
  const sandboxPayBlock = sandboxDigitalPaymentBlockReason(restaurantId);
  if (sandboxPayBlock) {
    throw new Error(sandboxPayBlock);
  }
  const reserved = await reserveHostedChargeChannel(payment.id);
  if (!reserved.ok) {
    throw new Error(reserved.message);
  }
  const base = getPaymentPublicBaseUrl();
  return hyperPayCreateSignedCheckoutUrl(payment, {
    successUrl: `${base}/payment/hyperpay/success?payment_id=${payment.id}`,
    errorUrl: `${base}/payment/hyperpay/failed?payment_id=${payment.id}`,
  });
}

/** Legacy /pay hop — unpaid payment only. */
export async function resolveUnpaidPaymentForRedirect(
  paymentId: string
): Promise<
  | { ok: true; payment: PaymentRequestRow; checkoutUrl: string }
  | { ok: false; httpStatus: number; message: string }
> {
  const payment = await findUnpaidPaymentRequest(paymentId);
  if (!payment) {
    const existing = await findPaymentRequestById(paymentId);
    if (!existing) {
      return { ok: false, httpStatus: 404, message: 'Payment not found' };
    }
    if (await findPaymentSuperseded(paymentId)) {
      return { ok: false, httpStatus: 410, message: 'Payment session is no longer valid' };
    }
    if (existing.is_paid) {
      return { ok: false, httpStatus: 409, message: 'Payment already completed' };
    }
    return { ok: false, httpStatus: 404, message: 'Payment not found' };
  }
  if (await isLinkedOrderAlreadyPaid(payment.id)) {
    return { ok: false, httpStatus: 409, message: 'Payment already completed' };
  }
  const checkoutUrl = await createSignedCheckoutUrlForPayment(payment);
  return { ok: true, payment, checkoutUrl };
}