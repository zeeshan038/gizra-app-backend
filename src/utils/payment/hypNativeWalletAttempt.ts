import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import {
  clearHypChargeChannel,
  reserveHypChargeChannelInTx,
  readHypChargeChannel,
  type HypChargeChannel,
} from './hypCheckoutChargeChannel';
import { findPaymentRequestById, type PaymentRequestRow } from './paymentRequestRepository';
export type NativeWalletType = 'google_pay' | 'apple_pay';

export type NativeWalletAttemptStatus =
  | 'in_progress'
  | 'succeeded'
  | 'failed'
  | 'unresolved';

export const NATIVE_WALLET_IN_PROGRESS_STALE_MS = Number(
  process.env.HYP_NATIVE_WALLET_IN_PROGRESS_STALE_MS ?? 120_000
);

export function fingerprintNativeWalletToken(walletTokenJson: string): string {
  return createHash('sha256').update(walletTokenJson.trim()).digest('hex');
}

export type BeginNativeWalletAttemptInput = {
  paymentRequestId: string;
  userId: number;
  walletType: NativeWalletType;
  walletTokenFingerprint: string;
  idempotencyKey?: string | null;
};

export type BeginNativeWalletAttemptResult =
  | { action: 'proceed'; attemptId: bigint }
  | {
      action: 'already_paid';
      payment: PaymentRequestRow;
      orderId: string | null;
    }
  | {
      action: 'replay';
      paymentStatus: 'confirmed' | 'failed';
      payment_request_id: string;
      order_id: string | null;
      message?: string;
    }
  | { action: 'unresolved'; payment_request_id: string; message: string }
  | { action: 'conflict'; httpStatus: number; message: string }
  | {
      action: 'token_reuse';
      httpStatus: number;
      message: string;
    };

type AttemptRow = {
  id: bigint;
  attempt_status: string;
  payment_request_id: string;
  result_order_id: string | null;
  last_error: string | null;
  hyp_transaction_id: string | null;
  created_at: Date;
};

async function loadLatestAttempts(
  tx: Prisma.TransactionClient,
  paymentRequestId: string
): Promise<AttemptRow[]> {
  return tx.$queryRaw<AttemptRow[]>`
    SELECT id, attempt_status, payment_request_id, result_order_id, last_error,
           hyp_transaction_id, created_at
    FROM hyp_native_wallet_attempts
    WHERE payment_request_id = ${paymentRequestId}
    ORDER BY id DESC
    LIMIT 5
  `;
}

function replayFromAttempt(row: AttemptRow): BeginNativeWalletAttemptResult {
  if (row.attempt_status === 'succeeded') {
    return {
      action: 'replay',
      paymentStatus: 'confirmed',
      payment_request_id: row.payment_request_id,
      order_id: row.result_order_id,
    };
  }
  if (row.attempt_status === 'failed') {
    return {
      action: 'replay',
      paymentStatus: 'failed',
      payment_request_id: row.payment_request_id,
      order_id: null,
      message: row.last_error ?? 'Wallet payment declined',
    };
  }
  return {
    action: 'unresolved',
    payment_request_id: row.payment_request_id,
    message: 'A wallet payment attempt is unresolved. Poll payment-status or wait for reconciliation.',
  };
}

export async function beginNativeWalletAttempt(
  input: BeginNativeWalletAttemptInput
): Promise<BeginNativeWalletAttemptResult> {
  const paymentId = input.paymentRequestId.trim();
  const userIdStr = String(input.userId);
  const idem = input.idempotencyKey?.trim() || null;

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hyp:native:${paymentId}`}))`;

    const payRows = await tx.$queryRaw<Record<string, unknown>[]>`
      SELECT * FROM payment_requests WHERE id = ${paymentId} FOR UPDATE
    `;
    if (!payRows.length) {
      return { action: 'conflict', httpStatus: 404, message: 'Payment not found' };
    }
    const payment = (await findPaymentRequestById(paymentId))!;
    if (payment.payer_id !== userIdStr) {
      return { action: 'conflict', httpStatus: 403, message: 'Payment does not belong to this user' };
    }
    if (payment.is_paid) {
      return {
        action: 'already_paid',
        payment,
        orderId: payment.attribute_id ?? null,
      };
    }

    const hostedChannel = readHypChargeChannel(payment);
    if (hostedChannel === 'hosted') {
      return {
        action: 'conflict',
        httpStatus: 409,
        message: 'Card checkout is already in progress for this payment',
      };
    }

    if (idem) {
      const idemRows = await tx.$queryRaw<AttemptRow[]>`
        SELECT id, attempt_status, payment_request_id, result_order_id, last_error,
               hyp_transaction_id, created_at
        FROM hyp_native_wallet_attempts
        WHERE user_id = ${userIdStr} AND idempotency_key = ${idem}
        LIMIT 1
      `;
      if (idemRows[0]) {
        return replayFromAttempt(idemRows[0]);
      }
    }

    const tokenRows = await tx.$queryRaw<
      Array<{ payment_request_id: string; attempt_status: string; result_order_id: string | null; last_error: string | null }>
    >`
      SELECT payment_request_id, attempt_status, result_order_id, last_error
      FROM hyp_native_wallet_attempts
      WHERE wallet_token_fingerprint = ${input.walletTokenFingerprint}
      LIMIT 1
    `;
    if (tokenRows[0]) {
      const row = tokenRows[0];
      if (row.payment_request_id !== paymentId) {
        return {
          action: 'token_reuse',
          httpStatus: 409,
          message: 'This wallet token was already submitted for another payment',
        };
      }
      if (row.attempt_status === 'succeeded' || row.attempt_status === 'failed') {
        return replayFromAttempt({
          id: BigInt(0),
          attempt_status: row.attempt_status,
          payment_request_id: paymentId,
          result_order_id: row.result_order_id,
          last_error: row.last_error,
          hyp_transaction_id: null,
          created_at: new Date(),
        });
      }
      if (row.attempt_status === 'unresolved' || row.attempt_status === 'in_progress') {
        return replayFromAttempt({
          id: BigInt(0),
          attempt_status: row.attempt_status,
          payment_request_id: paymentId,
          result_order_id: null,
          last_error: null,
          hyp_transaction_id: null,
          created_at: new Date(),
        });
      }
    }

    const attempts = await loadLatestAttempts(tx, paymentId);
    const now = Date.now();
    for (const row of attempts) {
      if (row.attempt_status === 'unresolved') {
        return {
          action: 'unresolved',
          payment_request_id: paymentId,
          message:
            'Previous wallet payment outcome is unresolved. Poll GET /consumer/order/payment-status.',
        };
      }
      if (row.attempt_status === 'in_progress') {
        const age = now - row.created_at.getTime();
        if (age < NATIVE_WALLET_IN_PROGRESS_STALE_MS) {
          return {
            action: 'conflict',
            httpStatus: 409,
            message: 'A wallet payment is already being processed for this checkout',
          };
        }
        await tx.$executeRaw`
          UPDATE hyp_native_wallet_attempts
          SET attempt_status = 'unresolved',
              last_error = 'Stale in_progress attempt — awaiting reconciliation',
              updated_at = NOW()
          WHERE id = ${row.id}
        `;
        return {
          action: 'unresolved',
          payment_request_id: paymentId,
          message:
            'Previous wallet payment timed out or stalled. Poll payment-status; do not resubmit until resolved.',
        };
      }
    }

    const reserve = await reserveHypChargeChannelInTx(tx, paymentId, 'native_wallet');
    if (!reserve.ok) {
      if (reserve.reason === 'paid') {
        return {
          action: 'already_paid',
          payment,
          orderId: payment.attribute_id ?? null,
        };
      }
      return {
        action: 'conflict',
        httpStatus: 409,
        message: reserve.message,
      };
    }

    const inserted = await tx.$queryRaw<Array<{ id: bigint }>>`
      INSERT INTO hyp_native_wallet_attempts (
        payment_request_id, user_id, wallet_type, wallet_token_fingerprint,
        idempotency_key, attempt_status, created_at, updated_at
      ) VALUES (
        ${paymentId}, ${userIdStr}, ${input.walletType}, ${input.walletTokenFingerprint},
        ${idem}, 'in_progress', NOW(), NOW()
      )
      RETURNING id
    `;
    return { action: 'proceed', attemptId: inserted[0].id };
  });
}

export async function finishNativeWalletAttempt(params: {
  attemptId: bigint;
  status: Exclude<NativeWalletAttemptStatus, 'in_progress'>;
  hypTransactionId?: string | null;
  resultOrderId?: string | null;
  lastError?: string | null;
  clearChannel?: boolean;
}): Promise<void> {
  await prisma.$executeRaw`
    UPDATE hyp_native_wallet_attempts
    SET attempt_status = ${params.status},
        hyp_transaction_id = COALESCE(${params.hypTransactionId ?? null}, hyp_transaction_id),
        result_order_id = COALESCE(${params.resultOrderId ?? null}, result_order_id),
        last_error = ${params.lastError ?? null},
        updated_at = NOW()
    WHERE id = ${params.attemptId}
  `;
  if (params.clearChannel && (params.status === 'succeeded' || params.status === 'failed')) {
    const rows = await prisma.$queryRaw<Array<{ payment_request_id: string }>>`
      SELECT payment_request_id FROM hyp_native_wallet_attempts WHERE id = ${params.attemptId} LIMIT 1
    `;
    const paymentId = rows[0]?.payment_request_id;
    if (paymentId) await clearHypChargeChannel(paymentId);
  }
}

export async function paymentHasUnresolvedNativeWalletAttempt(
  paymentRequestId: string
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id::text FROM hyp_native_wallet_attempts
    WHERE payment_request_id = ${paymentRequestId}
      AND attempt_status = 'unresolved'
    LIMIT 1
  `;
  return rows.length > 0;
}

export async function reserveHostedChargeChannel(paymentRequestId: string): Promise<
  | { ok: true }
  | { ok: false; httpStatus: number; message: string; busyChannel?: HypChargeChannel }
> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hyp:native:${paymentRequestId}`}))`;
    const reserve = await reserveHypChargeChannelInTx(tx, paymentRequestId, 'hosted');
    if (!reserve.ok) {
      if (reserve.reason === 'paid') {
        return { ok: false, httpStatus: 409, message: 'Payment already completed' };
      }
      return {
        ok: false,
        httpStatus: 409,
        message: reserve.message,
        busyChannel: reserve.busyChannel,
      };
    }
    return { ok: true };
  });
}