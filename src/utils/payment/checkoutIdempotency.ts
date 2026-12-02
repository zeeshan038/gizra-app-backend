import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/database';

export class CheckoutIdempotencyConflictError extends Error {
  constructor(message = 'Idempotency-Key was already used with a different checkout payload') {
    super(message);
    this.name = 'CheckoutIdempotencyConflictError';
  }
}

function hashPayload(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function resolveCheckoutIdempotency(params: {
  idempotencyKey: string | null | undefined;
  userId: number;
  checkoutPayload: Record<string, unknown>;
}): Promise<{
  isReplay: boolean;
  paymentRequestId?: string;
  orderId?: string;
}> {
  const key = params.idempotencyKey?.trim();
  if (!key) return { isReplay: false };

  const payloadHash = hashPayload(params.checkoutPayload);
  const rows = await prisma.$queryRaw<
    Array<{ payment_request_id: string; order_id: string | null; payload_hash: string }>
  >`
    SELECT payment_request_id, order_id, payload_hash
    FROM checkout_idempotency_keys
    WHERE user_id = ${String(params.userId)}
      AND idempotency_key = ${key}
    LIMIT 1
  `;

  if (rows.length) {
    const row = rows[0];
    if (row.payload_hash !== payloadHash) {
      throw new CheckoutIdempotencyConflictError();
    }
    return {
      isReplay: true,
      paymentRequestId: row.payment_request_id,
      orderId: row.order_id ?? undefined,
    };
  }

  return { isReplay: false };
}

export async function saveCheckoutIdempotencyInTx(
  tx: Prisma.TransactionClient,
  params: {
    idempotencyKey: string;
    userId: number;
    checkoutPayload: Record<string, unknown>;
    paymentRequestId: string;
    orderId?: string | null;
  }
): Promise<void> {
  const payloadHash = hashPayload(params.checkoutPayload);
  const now = new Date();
  await tx.$executeRaw`
    INSERT INTO checkout_idempotency_keys (
      idempotency_key, user_id, payload_hash, payment_request_id, order_id, created_at, updated_at
    ) VALUES (
      ${params.idempotencyKey},
      ${String(params.userId)},
      ${payloadHash},
      ${params.paymentRequestId},
      ${params.orderId ?? null},
      ${now},
      ${now}
    )
    ON CONFLICT (user_id, idempotency_key) DO UPDATE SET
      payment_request_id = EXCLUDED.payment_request_id,
      order_id = COALESCE(EXCLUDED.order_id, checkout_idempotency_keys.order_id),
      updated_at = ${now}
    WHERE checkout_idempotency_keys.payload_hash = ${payloadHash}
  `;
}

export async function saveCheckoutIdempotency(params: {
  idempotencyKey: string;
  userId: number;
  checkoutPayload: Record<string, unknown>;
  paymentRequestId: string;
  orderId?: string | null;
}): Promise<void> {
  await saveCheckoutIdempotencyInTx(prisma, params);
}

export async function findCheckoutIdempotency(
  userId: number,
  key: string
): Promise<{
  paymentRequestId: string;
  orderId: string | null;
} | null> {
  const rows = await prisma.$queryRaw<Array<{ payment_request_id: string; order_id: string | null }>>`
    SELECT payment_request_id, order_id
    FROM checkout_idempotency_keys
    WHERE user_id = ${String(userId)}
      AND idempotency_key = ${key}
    LIMIT 1
  `;
  if (!rows.length) return null;
  return {
    paymentRequestId: String(rows[0].payment_request_id),
    orderId: rows[0].order_id != null ? String(rows[0].order_id) : null,
  };
}