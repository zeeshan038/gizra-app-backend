import prisma from '../../config/database';
import { activateVerifiedPaidOrderPayment } from './hypOrderPaymentActivation';
import { clearHypChargeChannel } from './hypCheckoutChargeChannel';
import {
  finishNativeWalletAttempt,
  type NativeWalletAttemptStatus,
} from './hypNativeWalletAttempt';
import { findPaymentRequestById, markPaymentRequestPaid } from './paymentRequestRepository';
import { recordManualReviewException } from './hypCheckoutRecoveryEligibility';
import {
  runAtomicVerifiedWalletTopUp,
  WALLET_TOP_UP_ATTRIBUTE,
  WalletTopUpMismatchError,
} from './hypWalletTopUpCommit';
import { runWalletFailedPaymentHook } from './orderDigitalPaymentHooks';
import { hyperPayLog } from './hyperPayLogger';

export type NativeWalletAttemptListRow = {
  attempt_id: string;
  payment_request_id: string;
  user_id: string;
  wallet_type: string;
  attempt_status: string;
  hyp_transaction_id: string | null;
  result_order_id: string | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
  payment_amount: number | null;
  is_paid: boolean;
};

export async function listUnresolvedNativeWalletAttempts(
  limit = 50
): Promise<NativeWalletAttemptListRow[]> {
  const cap = Math.min(Math.max(limit, 1), 200);
  return prisma.$queryRaw<NativeWalletAttemptListRow[]>`
    SELECT a.id::text AS attempt_id, a.payment_request_id, a.user_id, a.wallet_type,
           a.attempt_status, a.hyp_transaction_id, a.result_order_id, a.last_error,
           a.created_at, a.updated_at,
           pr.payment_amount::float AS payment_amount, pr.is_paid
    FROM hyp_native_wallet_attempts a
    INNER JOIN payment_requests pr ON pr.id = a.payment_request_id
    WHERE a.attempt_status = 'unresolved'
    ORDER BY a.updated_at ASC
    LIMIT ${cap}
  `;
}

export type AdminResolveNativeWalletInput =
  | {
      attemptId: bigint;
      resolution: 'no_charge';
      adminId: string;
      isSuperAdmin: boolean;
      detail?: string;
    }
  | {
      attemptId: bigint;
      resolution: 'confirm_paid';
      adminId: string;
      isSuperAdmin: boolean;
      hypTransactionId: string;
      detail?: string;
    };

export type AdminResolveNativeWalletResult =
  | { ok: true; attempt_status: Exclude<NativeWalletAttemptStatus, 'in_progress'> }
  | { ok: false; httpStatus: number; message: string };

/**
 * Manual reconciliation when Hyp support confirms outcome (no automated txn lookup).
 */
export async function adminResolveNativeWalletAttempt(
  input: AdminResolveNativeWalletInput
): Promise<AdminResolveNativeWalletResult> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: bigint;
      payment_request_id: string;
      attempt_status: string;
      result_order_id: string | null;
    }>
  >`
    SELECT id, payment_request_id, attempt_status, result_order_id
    FROM hyp_native_wallet_attempts WHERE id = ${input.attemptId} LIMIT 1
  `;
  const row = rows[0];
  if (!row) {
    return { ok: false, httpStatus: 404, message: 'Attempt not found' };
  }
  if (row.attempt_status !== 'unresolved') {
    return {
      ok: false,
      httpStatus: 409,
      message: `Attempt is ${row.attempt_status}; only unresolved attempts can be reconciled`,
    };
  }

  const payment = await findPaymentRequestById(row.payment_request_id);
  if (!payment) {
    return { ok: false, httpStatus: 404, message: 'Payment not found' };
  }

  const isTopUp = payment.attribute === WALLET_TOP_UP_ATTRIBUTE;
  if (isTopUp && !input.isSuperAdmin) {
    return { ok: false, httpStatus: 403, message: 'Super admin access required' };
  }

  if (input.resolution === 'no_charge') {
    await finishNativeWalletAttempt({
      attemptId: row.id,
      status: 'failed',
      lastError: input.detail ?? 'Admin: no gateway charge confirmed',
      clearChannel: true,
    });
    if (isTopUp) await runWalletFailedPaymentHook(payment);
    hyperPayLog('admin_native_wallet_no_charge', {
      attempt_id: row.id.toString(),
      payment_id: payment.id,
      admin_id: input.adminId,
    });
    return { ok: true, attempt_status: 'failed' };
  }

  const txn = input.hypTransactionId.trim();
  if (!txn) {
    return { ok: false, httpStatus: 400, message: 'hyp_transaction_id required' };
  }

  if (isTopUp) {
    try {
      await runAtomicVerifiedWalletTopUp({
        paymentRequestId: payment.id,
        hypTransactionId: txn,
        gatewaySign: null,
        gatewayAmount: payment.payment_amount,
      });
    } catch (e) {
      if (!(e instanceof WalletTopUpMismatchError)) throw e;
      return { ok: false, httpStatus: 409, message: e.message };
    }
  } else if (!payment.is_paid) {
    await markPaymentRequestPaid({
      id: payment.id,
      payment_method: 'hypay',
      transaction_id: txn,
      gateway_callback_url: null,
    });
  }

  const refreshed = (await findPaymentRequestById(payment.id))!;
  let orderId = isTopUp ? null : refreshed.attribute_id ?? row.result_order_id ?? null;
  if (refreshed.attribute === 'order') {
    const activated = await activateVerifiedPaidOrderPayment(refreshed);
    if (!activated) {
      await recordManualReviewException(
        refreshed,
        input.detail ?? 'Admin confirm_paid: order activation incomplete'
      );
      return {
        ok: false,
        httpStatus: 409,
        message: 'Payment marked paid but order activation failed — check financial exceptions',
      };
    }
    orderId = refreshed.attribute_id ?? orderId;
  }

  await finishNativeWalletAttempt({
    attemptId: row.id,
    status: 'succeeded',
    hypTransactionId: txn,
    resultOrderId: orderId,
    clearChannel: true,
  });

  hyperPayLog('admin_native_wallet_confirm_paid', {
    attempt_id: row.id.toString(),
    payment_id: payment.id,
    hyp_transaction_id: txn,
    admin_id: input.adminId,
  });

  return { ok: true, attempt_status: 'succeeded' };
}