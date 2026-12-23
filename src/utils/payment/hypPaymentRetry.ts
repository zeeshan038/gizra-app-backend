import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { hyperPayLog } from './hyperPayLogger';

/** Latest attempt for the same order: a paid one wins, otherwise the one not yet superseded. */
async function findCurrentPaymentRequestId(paymentRequestId: string): Promise<string> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT cur.id::text AS id
    FROM payment_requests src
    INNER JOIN payment_requests cur
      ON cur.attribute = 'order' AND cur.attribute_id = src.attribute_id
    WHERE src.id = ${paymentRequestId}
      AND src.attribute = 'order'
      AND (cur.is_paid = true OR cur.superseded_at IS NULL)
    ORDER BY cur.is_paid DESC, cur.created_at DESC NULLS LAST
    LIMIT 1
  `;
  return rows[0]?.id?.trim() ?? paymentRequestId;
}

/** True when the order behind this payment request has already been charged successfully. */
export async function isLinkedOrderAlreadyPaid(paymentRequestId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ found: number }>>`
    SELECT 1 AS found
    FROM payment_requests pr
    INNER JOIN orders o ON o.id::text = pr.attribute_id
    WHERE pr.id = ${paymentRequestId}
      AND pr.attribute = 'order'
      AND o.payment_status = 'paid'
    LIMIT 1
  `;
  return rows.length > 0;
}

/**
 * Returns the payment request a retry must use. When the order was marked `failed` by a
 * gateway decline, the declined request is superseded and a fresh one is created for the
 * SAME order. Paid, in-progress and still-open requests are returned unchanged.
 */
export async function resolvePaymentRequestForRetry(
  paymentRequestId: string,
  overrides: { callback?: string; paymentPlatform?: string } = {}
): Promise<string> {
  const currentId = await findCurrentPaymentRequestId(paymentRequestId);

  return prisma.$transaction(
    async (tx: Prisma.TransactionClient) => {
      // Same lock order as commitVerifiedOrderPaymentInTransaction.
      const payments = await tx.$queryRaw<
        Array<{
          is_paid: boolean;
          superseded_at: Date | null;
          attribute: string | null;
          attribute_id: string | null;
          additional_data: string | null;
        }>
      >`
        SELECT is_paid, superseded_at, attribute, attribute_id, additional_data
        FROM payment_requests WHERE id = ${currentId} FOR UPDATE
      `;
      const payment = payments[0];
      if (!payment || payment.is_paid || payment.attribute !== 'order') return currentId;
      if (!payment.attribute_id || !/^\d+$/.test(payment.attribute_id)) return currentId;
      // A concurrent retry replaced it between the lookup and the lock.
      if (payment.superseded_at) return findCurrentPaymentRequestId(currentId);

      const orderId = BigInt(payment.attribute_id);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hyp:pay:${currentId}`}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hyp:ord:${orderId.toString()}`}))`;
      const orders = await tx.$queryRaw<
        Array<{ order_status: string | null; payment_status: string | null }>
      >`
        SELECT order_status, payment_status FROM orders WHERE id = ${orderId} FOR UPDATE
      `;
      const order = orders[0];
      if (!order || order.payment_status === 'paid' || order.order_status !== 'failed') {
        return currentId;
      }

      const walletBusy = await tx.$queryRaw<Array<{ found: number }>>`
        SELECT 1 AS found FROM hyp_native_wallet_attempts
        WHERE payment_request_id = ${currentId}
          AND attempt_status IN ('in_progress', 'unresolved')
        LIMIT 1
      `;
      if (walletBusy.length) return currentId;

      const data = payment.additional_data ? JSON.parse(payment.additional_data) : {};
      delete data.hyp_charge_channel;
      delete data.hyp_charge_channel_at;

      const newId = randomUUID();
      const now = new Date();
      await tx.$executeRaw`
        UPDATE payment_requests SET superseded_at = ${now}, updated_at = ${now}
        WHERE id = ${currentId}
      `;
      await tx.$executeRaw`
        INSERT INTO payment_requests (
          id, payer_id, receiver_id, payment_amount, success_hook, failure_hook,
          currency_code, payment_method, additional_data, payer_information,
          receiver_information, external_redirect_link, attribute, attribute_id,
          payment_platform, is_paid, created_at, updated_at
        )
        SELECT
          ${newId}, payer_id, receiver_id, payment_amount, success_hook, failure_hook,
          currency_code, payment_method, ${JSON.stringify(data)}, payer_information,
          receiver_information,
          COALESCE(${overrides.callback ?? null}, external_redirect_link),
          attribute, attribute_id,
          COALESCE(${overrides.paymentPlatform ?? null}, payment_platform),
          false, ${now}, ${now}
        FROM payment_requests WHERE id = ${currentId}
      `;

      const restoredStatus =
        data.checkout_flow === 'payment_first_pending_order' ? 'pending_payment' : 'pending';
      await tx.$executeRaw`
        UPDATE orders SET order_status = ${restoredStatus}, failed = NULL, updated_at = ${now}
        WHERE id = ${orderId}
      `;
      await tx.$executeRaw`
        UPDATE checkout_idempotency_keys
        SET payment_request_id = ${newId}, updated_at = ${now}
        WHERE payment_request_id = ${currentId}
      `;

      hyperPayLog('payment_attempt_replaced', {
        order_id: orderId.toString(),
        declined_payment_id: currentId,
        payment_id: newId,
      });
      return newId;
    },
    { maxWait: 15_000, timeout: 30_000 }
  );
}
