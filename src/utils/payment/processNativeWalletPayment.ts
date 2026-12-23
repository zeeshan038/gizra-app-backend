import prisma from '../../config/database';
import { completePaidCheckoutSnapshot } from './completePaidCheckoutSnapshot';
import { confirmAndCompleteHyperPayPayment } from './confirmHyperPayPayment';
import { isHyperPayFinancialSuccessCCode } from './hypPaymentValidation';
import { activateVerifiedPaidOrderPayment } from './hypOrderPaymentActivation';
import {
  HyperPaySoftWalletError,
  hyperPaySoftWalletCharge,
  softResponseToHypParams,
} from './hyperPaySoftWallet';
import { hyperPayLog } from './hyperPayLogger';
import { runFulfillmentOutboxOnce } from './orderFulfillmentOutbox';
import {
  beginNativeWalletAttempt,
  finishNativeWalletAttempt,
  fingerprintNativeWalletToken,
  type NativeWalletType,
} from './hypNativeWalletAttempt';
import {
  resolveSoftWalletTrustLevel,
  validateSoftWalletFinancialResponse,
} from './hyperPaySoftWalletVerification';
import { isLinkedOrderAlreadyPaid } from './hypPaymentRetry';
import { recordManualReviewException } from './hypCheckoutRecoveryEligibility';
import {
  findPaymentRequestById,
  markPaymentRequestPaid,
  type PaymentRequestRow,
} from './paymentRequestRepository';

export type { NativeWalletType };

export type ProcessNativeWalletInput = {
  paymentRequestId: string;
  userId: number;
  walletType: NativeWalletType;
  /** Raw JSON string from Google Pay / Apple Pay (Hyp WalletToken). */
  walletToken: string;
  idempotencyKey?: string | null;
};

export type ProcessNativeWalletResult =
  | { ok: true; status: 'paid'; order_id: string | null; payment_request_id: string }
  | {
      ok: false;
      status: 'failed';
      message: string;
      payment_request_id: string;
    }
  | {
      ok: false;
      status: 'unresolved';
      message: string;
      payment_request_id: string;
    }
  | { ok: false; status: 'error'; httpStatus: number; message: string };

/** Validate JSON shape only; forward the client string unchanged to Hyp WalletToken. */
function parseWalletToken(token: string, walletType: NativeWalletType): string {
  const trimmed = token.trim();
  if (!trimmed) throw new Error('wallet_token is required');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('wallet_token must be valid JSON');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('wallet_token must be a JSON object');
  }
  const obj = parsed as Record<string, unknown>;
  if (walletType === 'apple_pay' && !obj.paymentData) {
    throw new Error('Apple Pay wallet_token must include paymentData (Hyp native format)');
  }
  return trimmed;
}

async function completeOrderCheckoutAfterSoftSuccess(
  payment: PaymentRequestRow,
  hypParams: Record<string, unknown>,
  userId: number,
  txnId: string
): Promise<ProcessNativeWalletResult> {
  let current = await findPaymentRequestById(payment.id);
  if (!current) {
    return { ok: false, status: 'failed', message: 'Payment not found', payment_request_id: payment.id };
  }

  if (!current.is_paid) {
    await markPaymentRequestPaid({
      id: current.id,
      payment_method: 'hypay',
      transaction_id: txnId,
      gateway_callback_url: hypParams.Sign != null ? String(hypParams.Sign) : null,
    });
    current = (await findPaymentRequestById(payment.id))!;
  }

  const userProfile = await prisma.users.findUnique({
    where: { id: BigInt(userId) },
    select: { f_name: true, l_name: true, phone: true, email: true, wallet_balance: true },
  });

  try {
    const completed = await completePaidCheckoutSnapshot({
      payment: current,
      userId,
      userProfile: userProfile ?? undefined,
    });
    await runFulfillmentOutboxOnce(completed.orderId, payment.id);
    return {
      ok: true,
      status: 'paid',
      order_id: completed.orderId.toString(),
      payment_request_id: payment.id,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    hyperPayLog('native_wallet_checkout_complete_failed', { payment_id: payment.id, error: msg });
    return {
      ok: false,
      status: 'unresolved',
      message:
        'Payment captured but order activation is still processing. Poll GET /consumer/order/payment-status.',
      payment_request_id: payment.id,
    };
  }
}

async function afterSoftFinancialSuccess(
  payment: PaymentRequestRow,
  hypParams: Record<string, unknown>,
  userId: number,
  trustLevel: 'verify_ok' | 'binding_only'
): Promise<ProcessNativeWalletResult> {
  const skipVerify = trustLevel !== 'verify_ok';
  const confirm = await confirmAndCompleteHyperPayPayment({
    paymentRequestId: payment.id,
    hypParams,
    source: 'notify',
    skipGatewayVerify: skipVerify,
  });

  if (confirm.ok && confirm.status === 'paid') {
    return {
      ok: true,
      status: 'paid',
      order_id: confirm.orderId,
      payment_request_id: payment.id,
    };
  }

  const txnId = hypParams.Id != null ? String(hypParams.Id).trim() : '';
  if (!txnId) {
    await recordManualReviewException(
      payment,
      'Soft wallet financial success without gateway transaction Id'
    );
    return {
      ok: false,
      status: 'unresolved',
      message:
        'Payment outcome is uncertain (missing gateway transaction Id). Poll payment-status; do not resubmit until resolved.',
      payment_request_id: payment.id,
    };
  }

  const refreshed = await findPaymentRequestById(payment.id);
  if (!refreshed) {
    return { ok: false, status: 'failed', message: 'Payment not found', payment_request_id: payment.id };
  }

  if (refreshed.attribute === 'order_checkout') {
    return completeOrderCheckoutAfterSoftSuccess(refreshed, hypParams, userId, txnId);
  }

  if (refreshed.attribute === 'order') {
    const activated = await activateVerifiedPaidOrderPayment(refreshed);
    if (activated) {
      return {
        ok: true,
        status: 'paid',
        order_id: refreshed.attribute_id ?? null,
        payment_request_id: payment.id,
      };
    }
    return {
      ok: false,
      status: 'unresolved',
      message:
        'Payment captured but order activation is still processing. Poll GET /consumer/order/payment-status.',
      payment_request_id: payment.id,
    };
  }

  return {
    ok: false,
    status: 'unresolved',
    message:
      'Payment captured but fulfillment is still processing. Poll GET /consumer/order/payment-status.',
    payment_request_id: payment.id,
  };
}

export async function processNativeWalletPayment(
  input: ProcessNativeWalletInput
): Promise<ProcessNativeWalletResult> {
  const paymentId = input.paymentRequestId.trim();

  let walletTokenJson: string;
  try {
    walletTokenJson = parseWalletToken(input.walletToken, input.walletType);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, status: 'error', httpStatus: 400, message: msg };
  }

  // Another attempt may already have paid this order; never charge it twice.
  if (await isLinkedOrderAlreadyPaid(paymentId)) {
    const paid = await findPaymentRequestById(paymentId);
    if (paid && paid.payer_id === String(input.userId)) {
      return {
        ok: true,
        status: 'paid',
        order_id: paid.attribute_id,
        payment_request_id: paymentId,
      };
    }
  }

  const tokenFingerprint = fingerprintNativeWalletToken(walletTokenJson);
  const slot = await beginNativeWalletAttempt({
    paymentRequestId: paymentId,
    userId: input.userId,
    walletType: input.walletType,
    walletTokenFingerprint: tokenFingerprint,
    idempotencyKey: input.idempotencyKey,
  });

  if (slot.action === 'already_paid') {
    return {
      ok: true,
      status: 'paid',
      order_id: slot.orderId,
      payment_request_id: paymentId,
    };
  }
  if (slot.action === 'replay') {
    if (slot.paymentStatus === 'confirmed') {
      return {
        ok: true,
        status: 'paid',
        order_id: slot.order_id,
        payment_request_id: slot.payment_request_id,
      };
    }
    return {
      ok: false,
      status: 'failed',
      message: slot.message ?? 'Wallet payment declined',
      payment_request_id: slot.payment_request_id,
    };
  }
  if (slot.action === 'unresolved') {
    return {
      ok: false,
      status: 'unresolved',
      message: slot.message,
      payment_request_id: slot.payment_request_id,
    };
  }
  if (slot.action === 'conflict' || slot.action === 'token_reuse') {
    return { ok: false, status: 'error', httpStatus: slot.httpStatus, message: slot.message };
  }

  const attemptId = slot.attemptId;
  const payment = await findPaymentRequestById(paymentId);
  if (!payment) {
    await finishNativeWalletAttempt({
      attemptId,
      status: 'failed',
      lastError: 'Payment not found',
      clearChannel: true,
    });
    return { ok: false, status: 'error', httpStatus: 404, message: 'Payment not found' };
  }

  if (payment.attribute_id) {
    const order = await prisma.orders.findUnique({
      where: { id: BigInt(payment.attribute_id) },
      select: { restaurant_id: true },
    });
    const { sandboxDigitalPaymentBlockReason } = await import('../pos/sandbox/partnerSandboxIsolation');
    const sandboxPayBlock = sandboxDigitalPaymentBlockReason(
      order?.restaurant_id != null ? Number(order.restaurant_id) : null
    );
    if (sandboxPayBlock) {
      await finishNativeWalletAttempt({
        attemptId,
        status: 'failed',
        lastError: sandboxPayBlock,
        clearChannel: true,
      });
      return { ok: false, status: 'error', httpStatus: 403, message: sandboxPayBlock };
    }
  }

  let soft: Record<string, string>;
  try {
    soft = await hyperPaySoftWalletCharge(payment, walletTokenJson);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    hyperPayLog('native_wallet_soft_failed', { payment_id: payment.id, error: msg });
    if (e instanceof HyperPaySoftWalletError && e.code === 'timeout') {
      await finishNativeWalletAttempt({
        attemptId,
        status: 'unresolved',
        lastError: msg,
        clearChannel: false,
      });
      return {
        ok: false,
        status: 'unresolved',
        message:
          'Wallet payment timed out before a definitive response. Poll GET /consumer/order/payment-status; do not resubmit until resolved.',
        payment_request_id: payment.id,
      };
    }
    await finishNativeWalletAttempt({
      attemptId,
      status: 'failed',
      lastError: msg,
      clearChannel: true,
    });
    return { ok: false, status: 'failed', message: msg, payment_request_id: payment.id };
  }

  const hypParams = softResponseToHypParams(soft);
  if (hypParams.Order == null) hypParams.Order = payment.id;

  if (!isHyperPayFinancialSuccessCCode(hypParams.CCode)) {
    const errMsg = soft.errMsg ?? soft.ErrMsg ?? 'Wallet payment declined';
    await finishNativeWalletAttempt({
      attemptId,
      status: 'failed',
      lastError: String(errMsg),
      hypTransactionId: hypParams.Id != null ? String(hypParams.Id) : null,
      clearChannel: true,
    });
    return {
      ok: false,
      status: 'failed',
      message: String(errMsg),
      payment_request_id: payment.id,
    };
  }

  const validation = validateSoftWalletFinancialResponse(payment, hypParams);
  if (!validation.ok) {
    const ambiguous = validation.disposition === 'unresolved';
    if (ambiguous) {
      await recordManualReviewException(payment, validation.message);
    }
    await finishNativeWalletAttempt({
      attemptId,
      status: ambiguous ? 'unresolved' : 'failed',
      lastError: validation.message,
      hypTransactionId: hypParams.Id != null ? String(hypParams.Id) : null,
      clearChannel: !ambiguous,
    });
    return {
      ok: false,
      status: ambiguous ? 'unresolved' : 'failed',
      message: ambiguous
        ? `${validation.message} Poll GET /consumer/order/payment-status.`
        : validation.message,
      payment_request_id: payment.id,
    };
  }

  const trust = await resolveSoftWalletTrustLevel(hypParams);
  if (trust === 'verify_failed') {
    await finishNativeWalletAttempt({
      attemptId,
      status: 'unresolved',
      lastError: 'Gateway VERIFY failed for Soft response Sign',
      hypTransactionId: hypParams.Id != null ? String(hypParams.Id) : null,
      clearChannel: false,
    });
    return {
      ok: false,
      status: 'unresolved',
      message: 'Payment verification pending with the gateway. Poll payment-status.',
      payment_request_id: payment.id,
    };
  }

  const trustLevel: 'verify_ok' | 'binding_only' =
    trust === 'verify_ok' ? 'verify_ok' : 'binding_only';
  const outcome = await afterSoftFinancialSuccess(payment, hypParams, input.userId, trustLevel);

  if (outcome.ok) {
    await finishNativeWalletAttempt({
      attemptId,
      status: 'succeeded',
      hypTransactionId: hypParams.Id != null ? String(hypParams.Id) : null,
      resultOrderId: outcome.order_id,
      clearChannel: true,
    });
    return outcome;
  }

  const attemptStatus = outcome.status === 'unresolved' ? 'unresolved' : 'failed';
  await finishNativeWalletAttempt({
    attemptId,
    status: attemptStatus,
    hypTransactionId: hypParams.Id != null ? String(hypParams.Id) : null,
    lastError: outcome.message,
    clearChannel: attemptStatus === 'failed',
  });
  return outcome;
}