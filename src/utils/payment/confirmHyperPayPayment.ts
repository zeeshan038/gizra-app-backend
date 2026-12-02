import prisma from '../../config/database';
import { hyperPayVerifyCallback } from './hyperPayService';
import { findPaymentRequestById, type PaymentRequestRow } from './paymentRequestRepository';
import { runFulfillmentOutboxOnce } from './orderFulfillmentOutbox';
import {
  hypAuditEventFingerprint,
  markHypPaymentEventProcessed,
  recordHypPaymentEvent,
} from './hypWebhookEventStore';
import { hyperPayLog, sanitizeHypParams } from './hyperPayLogger';
import {
  isHyperPayFinancialSuccessCCode,
  validateHyperPayCallbackBinding,
} from './hypPaymentValidation';
import { HypPaymentCommitError, runAtomicVerifiedOrderPayment } from './hypAtomicPaymentCommit';

export type ConfirmHyperPayInput = {
  paymentRequestId: string;
  hypParams: Record<string, unknown>;
  source: 'notify' | 'success' | 'reconcile' | 'recovery';
  /** Test hook — skip live VERIFY. */
  skipGatewayVerify?: boolean;
};

export type ConfirmHyperPayResult =
  | {
      ok: true;
      status: 'paid';
      orderId: string | null;
      paymentRequestId: string;
      alreadyProcessed: boolean;
      duplicateCharge?: boolean;
    }
  | { ok: true; status: 'pending'; paymentRequestId: string; message: string }
  | { ok: true; status: 'failed'; paymentRequestId: string; message: string }
  | { ok: false; httpStatus: number; message: string; paymentRequestId?: string };

async function resolveLinkedOrderId(payment: PaymentRequestRow): Promise<bigint | null> {
  if (payment.attribute === 'order' && payment.attribute_id && /^\d+$/.test(payment.attribute_id)) {
    return BigInt(payment.attribute_id);
  }
  return null;
}

export async function confirmAndCompleteHyperPayPayment(
  input: ConfirmHyperPayInput
): Promise<ConfirmHyperPayResult> {
  const paymentId = input.paymentRequestId.trim();
  const payment = await findPaymentRequestById(paymentId);
  if (!payment) {
    return { ok: false, httpStatus: 404, message: 'Payment not found' };
  }

  const auditFingerprint = hypAuditEventFingerprint(paymentId, input.source, input.hypParams);
  const recorded = await recordHypPaymentEvent({
    paymentRequestId: paymentId,
    source: input.source,
    fingerprint: auditFingerprint,
    ccode: input.hypParams.CCode != null ? String(input.hypParams.CCode) : null,
    hypTransactionId: input.hypParams.Id != null ? String(input.hypParams.Id) : null,
    payloadJson: JSON.stringify(sanitizeHypParams(input.hypParams)),
  });
  if (!recorded) {
    hyperPayLog('confirm_duplicate_audit_event', { payment_id: paymentId, source: input.source });
  }

  const missingHypFields =
    Object.keys(input.hypParams).length === 0 ||
    (input.hypParams.Order == null && input.hypParams.order == null);

  if (missingHypFields) {
    if (payment.is_paid) {
      const orderId = await resolveLinkedOrderId(payment);
      return {
        ok: true,
        status: 'paid',
        orderId: orderId?.toString() ?? null,
        paymentRequestId: paymentId,
        alreadyProcessed: true,
      };
    }
    return {
      ok: true,
      status: 'pending',
      paymentRequestId: paymentId,
      message: 'Payment verification pending',
    };
  }

  if (!isHyperPayFinancialSuccessCCode(input.hypParams.CCode)) {
    if (payment.is_paid) {
      const orderId = await resolveLinkedOrderId(payment);
      return {
        ok: true,
        status: 'paid',
        orderId: orderId?.toString() ?? null,
        paymentRequestId: paymentId,
        alreadyProcessed: true,
      };
    }
    return {
      ok: true,
      status: 'failed',
      paymentRequestId: paymentId,
      message: 'Payment declined',
    };
  }

  const binding = validateHyperPayCallbackBinding(payment, input.hypParams);
  if (!binding.ok) {
    hyperPayLog('confirm_validation_failed', {
      payment_id: paymentId,
      error: binding.reason,
    });
    if (payment.is_paid) {
      const orderId = await resolveLinkedOrderId(payment);
      return {
        ok: true,
        status: 'paid',
        orderId: orderId?.toString() ?? null,
        paymentRequestId: paymentId,
        alreadyProcessed: true,
      };
    }
    return {
      ok: false,
      httpStatus: binding.httpStatus,
      message: binding.reason,
      paymentRequestId: paymentId,
    };
  }

  const verified = input.skipGatewayVerify ? true : await hyperPayVerifyCallback(input.hypParams);
  if (!verified) {
    hyperPayLog('confirm_verify_failed', { payment_id: paymentId, source: input.source });
    if (payment.is_paid) {
      const orderId = await resolveLinkedOrderId(payment);
      return {
        ok: true,
        status: 'paid',
        orderId: orderId?.toString() ?? null,
        paymentRequestId: paymentId,
        alreadyProcessed: true,
      };
    }
    return {
      ok: true,
      status: 'pending',
      paymentRequestId: paymentId,
      message: 'Awaiting gateway verification',
    };
  }

  if (payment.attribute !== 'order' || !payment.attribute_id) {
    if (payment.is_paid) {
      return {
        ok: true,
        status: 'paid',
        orderId: null,
        paymentRequestId: paymentId,
        alreadyProcessed: true,
      };
    }
    return {
      ok: true,
      status: 'pending',
      paymentRequestId: paymentId,
      message: 'Checkout payment completion deferred (Phase 1 supports order-linked flow only)',
    };
  }

  const hypTxnId = String(input.hypParams.Id);
  const gatewaySign = input.hypParams.Sign != null ? String(input.hypParams.Sign) : null;

  try {
    const commit = await runAtomicVerifiedOrderPayment({
      paymentRequestId: paymentId,
      hypTransactionId: hypTxnId,
      gatewaySign,
    });

    if (
      commit.fulfillmentDispatchNeeded &&
      !commit.duplicateSuccessfulCharge &&
      commit.orderId
    ) {
      await runFulfillmentOutboxOnce(commit.orderId, paymentId);
    }

    await markHypPaymentEventProcessed(auditFingerprint);

    return {
      ok: true,
      status: 'paid',
      orderId: commit.orderId?.toString() ?? null,
      paymentRequestId: paymentId,
      alreadyProcessed: commit.alreadyProcessed,
      duplicateCharge: commit.duplicateSuccessfulCharge || undefined,
    };
  } catch (e) {
    const msg = e instanceof HypPaymentCommitError ? e.message : e instanceof Error ? e.message : String(e);
    hyperPayLog('confirm_atomic_commit_failed', { payment_id: paymentId, error: msg });
    if (payment.is_paid) {
      const orderId = await resolveLinkedOrderId(payment);
      return {
        ok: true,
        status: 'paid',
        orderId: orderId?.toString() ?? null,
        paymentRequestId: paymentId,
        alreadyProcessed: true,
      };
    }
    return { ok: false, httpStatus: 500, message: msg, paymentRequestId: paymentId };
  }
}

/**
 * Recovery for paid payment + pending_payment order (no broad legacy checkout recovery).
 */
export async function recoverStuckPaidPendingPaymentOrder(
  paymentRequestId: string
): Promise<ConfirmHyperPayResult> {
  const payment = await findPaymentRequestById(paymentRequestId.trim());
  if (!payment?.is_paid || payment.attribute !== 'order' || !payment.attribute_id) {
    return {
      ok: false,
      httpStatus: 400,
      message: 'Payment not eligible for recovery',
      paymentRequestId,
    };
  }
  const order = await prisma.orders.findUnique({
    where: { id: BigInt(payment.attribute_id) },
  });
  if (!order || order.order_status !== 'pending_payment') {
    return {
      ok: false,
      httpStatus: 400,
      message: 'Order not in pending_payment',
      paymentRequestId,
    };
  }
  if (!payment.transaction_id) {
    return {
      ok: false,
      httpStatus: 400,
      message: 'Payment missing verified transaction reference',
      paymentRequestId,
    };
  }

  return confirmAndCompleteHyperPayPayment({
    paymentRequestId,
    hypParams: {
      Order: payment.id,
      Id: payment.transaction_id,
      CCode: '0',
      Masof: (await import('./hyperPayConfig')).getHyperPayConfig().masof,
      Amount: String(payment.payment_amount),
      Coin: '1',
    },
    source: 'recovery',
    skipGatewayVerify: true,
  });
}