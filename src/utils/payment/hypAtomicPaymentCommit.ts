import { Prisma } from '@prisma/client';
import type { PaymentRequestRow } from './paymentRequestRepository';

const STORED_METHOD = 'hypay';

export class HypPaymentCommitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HypPaymentCommitError';
  }
}

export type AtomicPaymentCommitInput = {
  paymentRequestId: string;
  hypTransactionId: string;
  gatewaySign: string | null;
};

export type AtomicPaymentCommitResult = {
  orderId: bigint | null;
  alreadyProcessed: boolean;
  duplicateSuccessfulCharge: boolean;
  fulfillmentDispatchNeeded: boolean;
  newlyMarkedPaid: boolean;
};

function mapPaymentRow(row: Record<string, unknown>): PaymentRequestRow {
  return {
    id: String(row.id),
    payer_id: row.payer_id != null ? String(row.payer_id) : null,
    receiver_id: row.receiver_id != null ? String(row.receiver_id) : null,
    payment_amount: Number(row.payment_amount) || 0,
    gateway_callback_url:
      row.gateway_callback_url != null ? String(row.gateway_callback_url) : null,
    success_hook: row.success_hook != null ? String(row.success_hook) : null,
    failure_hook: row.failure_hook != null ? String(row.failure_hook) : null,
    transaction_id: row.transaction_id != null ? String(row.transaction_id) : null,
    currency_code: String(row.currency_code ?? 'USD'),
    payment_method: row.payment_method != null ? String(row.payment_method) : null,
    additional_data: row.additional_data != null ? String(row.additional_data) : null,
    is_paid: row.is_paid === true,
    payer_information: row.payer_information != null ? String(row.payer_information) : null,
    external_redirect_link:
      row.external_redirect_link != null ? String(row.external_redirect_link) : null,
    receiver_information:
      row.receiver_information != null ? String(row.receiver_information) : null,
    attribute_id: row.attribute_id != null ? String(row.attribute_id) : null,
    attribute: row.attribute != null ? String(row.attribute) : null,
    payment_platform: row.payment_platform != null ? String(row.payment_platform) : null,
  };
}

async function advisoryLockPaymentAndOrder(
  tx: Prisma.TransactionClient,
  paymentRequestId: string,
  orderId: bigint | null
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hyp:pay:${paymentRequestId}`}))`;
  if (orderId != null) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`hyp:ord:${orderId.toString()}`}))`;
  }
}

export async function lockPaymentRow(
  tx: Prisma.TransactionClient,
  paymentRequestId: string
): Promise<PaymentRequestRow | null> {
  const rows = await tx.$queryRaw<Record<string, unknown>[]>`
    SELECT * FROM payment_requests WHERE id = ${paymentRequestId} FOR UPDATE
  `;
  if (!rows.length) return null;
  return mapPaymentRow(rows[0]);
}

async function lockOrderRow(tx: Prisma.TransactionClient, orderId: bigint) {
  const rows = await tx.$queryRaw<Record<string, unknown>[]>`
    SELECT * FROM orders WHERE id = ${orderId} FOR UPDATE
  `;
  return rows[0] ?? null;
}

export async function recordFinancialException(
  tx: Prisma.TransactionClient,
  input: {
    orderId: bigint;
    paymentRequestId: string;
    gatewayTransactionId: string;
    amount: number;
    detail: string;
  },
  type: 'duplicate_successful_charge' | 'manual_review_required' = 'duplicate_successful_charge'
): Promise<void> {
  const now = new Date();
  await tx.$executeRaw`
    INSERT INTO hyp_payment_financial_exceptions (
      order_id, payment_request_id, gateway_transaction_id,
      exception_type, payment_amount, detail, created_at
    )
    SELECT
      CAST(${input.orderId.toString()} AS numeric),
      ${input.paymentRequestId},
      ${input.gatewayTransactionId},
      ${type},
      CAST(${input.amount} AS numeric),
      ${input.detail},
      ${now}
    WHERE NOT EXISTS (
      SELECT 1 FROM hyp_payment_financial_exceptions
      WHERE payment_request_id = ${input.paymentRequestId}
        AND gateway_transaction_id = ${input.gatewayTransactionId}
        AND exception_type = ${type}
    )
  `;
}

export async function markPaymentPaidInTx(
  tx: Prisma.TransactionClient,
  paymentRequestId: string,
  hypTransactionId: string,
  gatewaySign: string | null
): Promise<number> {
  const now = new Date();
  const updated = await tx.$executeRaw`
    UPDATE payment_requests
    SET is_paid = true,
        payment_method = ${STORED_METHOD},
        transaction_id = ${hypTransactionId},
        gateway_callback_url = COALESCE(${gatewaySign}, gateway_callback_url),
        updated_at = ${now}
    WHERE id = ${paymentRequestId} AND is_paid = false
  `;
  return Number(updated);
}

async function upsertOrderPaymentPaidInTx(
  tx: Prisma.TransactionClient,
  orderId: bigint,
  amount: number,
  paymentMethod: string,
  transactionRef: string
): Promise<void> {
  const orderIdDec = new Prisma.Decimal(orderId.toString());
  const now = new Date();
  const existing = await tx.order_payments.findFirst({
    where: { order_id: orderIdDec },
    orderBy: { id: 'desc' },
  });
  if (existing) {
    const updated = await tx.order_payments.updateMany({
      where: { id: existing.id, payment_status: { not: 'paid' } },
      data: {
        payment_status: 'paid',
        payment_method: paymentMethod,
        transaction_ref: transactionRef,
        amount: new Prisma.Decimal(amount),
        updated_at: now,
      },
    });
    if (Number(updated) === 0 && existing.payment_status !== 'paid') {
      await tx.order_payments.update({
        where: { id: existing.id },
        data: {
          payment_status: 'paid',
          payment_method: paymentMethod,
          transaction_ref: transactionRef,
          updated_at: now,
        },
      });
    }
    return;
  }
  await tx.order_payments.create({
    data: {
      order_id: orderIdDec,
      amount: new Prisma.Decimal(amount),
      payment_status: 'paid',
      payment_method: paymentMethod,
      transaction_ref: transactionRef,
      created_at: now,
      updated_at: now,
    },
  });
}

async function activateOrderPaidInTx(
  tx: Prisma.TransactionClient,
  orderId: bigint,
  payMethod: string,
  orderRow: Record<string, unknown>
): Promise<void> {
  const now = new Date();
  const currentStatus = String(orderRow.order_status ?? '');
  // `failed` came from an earlier decline; a verified charge supersedes it.
  const nextStatus =
    currentStatus === 'pending_payment' || currentStatus === 'failed' ? 'pending' : currentStatus;
  await tx.$executeRaw`
    UPDATE orders
    SET payment_status = 'paid',
        payment_method = ${payMethod},
        order_status = ${nextStatus},
        failed = CASE WHEN ${nextStatus} = 'pending' THEN NULL ELSE failed END,
        checked = false,
        updated_at = ${now}
    WHERE id = ${orderId}
  `;
}

export async function ensureOutboxRowInTx(
  tx: Prisma.TransactionClient,
  orderId: bigint,
  paymentRequestId: string
): Promise<void> {
  const now = new Date();
  const inserted = await tx.$executeRaw`
    INSERT INTO order_fulfillment_outbox (
      order_id, payment_request_id, status, payment_confirmed_at, created_at, updated_at
    )
    VALUES (CAST(${orderId.toString()} AS numeric), ${paymentRequestId}, 'pending', ${now}, ${now}, ${now})
    ON CONFLICT (order_id) DO NOTHING
  `;
  if (Number(inserted) === 0) {
    const rows = await tx.$queryRaw<Array<{ payment_request_id: string }>>`
      SELECT payment_request_id FROM order_fulfillment_outbox
      WHERE order_id::text = ${orderId.toString()} LIMIT 1
    `;
    const existing = rows[0];
    if (existing && existing.payment_request_id !== paymentRequestId) {
      throw new HypPaymentCommitError('Fulfillment outbox already linked to another payment');
    }
    await tx.$executeRaw`
      UPDATE order_fulfillment_outbox
      SET payment_confirmed_at = COALESCE(payment_confirmed_at, ${now}),
          updated_at = ${now}
      WHERE order_id::text = ${orderId.toString()}
    `;
  }
}

function resolveOrderId(payment: PaymentRequestRow): bigint | null {
  if (payment.attribute === 'order' && payment.attribute_id && /^\d+$/.test(payment.attribute_id)) {
    return BigInt(payment.attribute_id);
  }
  return null;
}

/**
 * Phase 1 atomic commit for attribute=order (pending_payment / B2 unpaid → paid).
 * Caller must run gateway VERIFY before invoking.
 */
export async function commitVerifiedOrderPaymentInTransaction(
  tx: Prisma.TransactionClient,
  input: AtomicPaymentCommitInput
): Promise<AtomicPaymentCommitResult> {
  const payment = await lockPaymentRow(tx, input.paymentRequestId);
  if (!payment) {
    throw new HypPaymentCommitError('Payment request not found');
  }

  const orderId = resolveOrderId(payment);
  if (orderId == null) {
    throw new HypPaymentCommitError('Payment is not linked to an order');
  }

  await advisoryLockPaymentAndOrder(tx, input.paymentRequestId, orderId);
  const orderRow = await lockOrderRow(tx, orderId);
  if (!orderRow) {
    throw new HypPaymentCommitError('Linked order not found');
  }

  const outboxRows = await tx.$queryRaw<Array<{ status: string; payment_request_id: string }>>`
    SELECT status, payment_request_id FROM order_fulfillment_outbox
    WHERE order_id::text = ${orderId.toString()} LIMIT 1
  `;
  const outbox = outboxRows[0];
  const orderPaid = String(orderRow.payment_status ?? '') === 'paid';
  const orderActive = String(orderRow.order_status ?? '') !== 'pending_payment';

  // Second successful charge on the same request (e.g. two open payment pages).
  if (
    payment.is_paid &&
    payment.transaction_id &&
    payment.transaction_id !== input.hypTransactionId
  ) {
    await recordFinancialException(tx, {
      orderId,
      paymentRequestId: input.paymentRequestId,
      gatewayTransactionId: input.hypTransactionId,
      amount: payment.payment_amount,
      detail: `Payment request already paid by transaction ${payment.transaction_id}`,
    });
    return {
      orderId,
      alreadyProcessed: true,
      duplicateSuccessfulCharge: true,
      fulfillmentDispatchNeeded: false,
      newlyMarkedPaid: false,
    };
  }

  if (payment.is_paid && orderPaid && orderActive) {
    return {
      orderId,
      alreadyProcessed: true,
      duplicateSuccessfulCharge: false,
      fulfillmentDispatchNeeded: outbox?.status !== 'completed',
      newlyMarkedPaid: false,
    };
  }

  const otherPaid = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM payment_requests
    WHERE attribute = 'order'
      AND attribute_id = ${orderId.toString()}
      AND is_paid = true
      AND id <> ${input.paymentRequestId}
    LIMIT 1
  `;

  if (orderPaid && orderActive && otherPaid.length) {
    await recordFinancialException(tx, {
      orderId,
      paymentRequestId: input.paymentRequestId,
      gatewayTransactionId: input.hypTransactionId,
      amount: payment.payment_amount,
      detail: `Order already paid via payment ${otherPaid[0].id}`,
    });
    if (!payment.is_paid) {
      await markPaymentPaidInTx(tx, input.paymentRequestId, input.hypTransactionId, input.gatewaySign);
    }
    return {
      orderId,
      alreadyProcessed: true,
      duplicateSuccessfulCharge: true,
      fulfillmentDispatchNeeded: false,
      newlyMarkedPaid: !payment.is_paid,
    };
  }

  let newlyMarkedPaid = false;
  if (!payment.is_paid) {
    const n = await markPaymentPaidInTx(
      tx,
      input.paymentRequestId,
      input.hypTransactionId,
      input.gatewaySign
    );
    if (n !== 1) {
      const again = await lockPaymentRow(tx, input.paymentRequestId);
      if (!again?.is_paid) {
        throw new HypPaymentCommitError('Failed to mark payment as paid');
      }
    } else {
      newlyMarkedPaid = true;
    }
  }

  const payMethod = STORED_METHOD;
  if (!orderPaid || String(orderRow.order_status ?? '') === 'pending_payment') {
    await activateOrderPaidInTx(tx, orderId, payMethod, orderRow);
  }

  await upsertOrderPaymentPaidInTx(
    tx,
    orderId,
    Number(orderRow.order_amount) || payment.payment_amount,
    payMethod,
    input.hypTransactionId
  );

  await ensureOutboxRowInTx(tx, orderId, input.paymentRequestId);

  const closedStatus = String(orderRow.order_status ?? '');
  if (['canceled', 'refunded', 'refund_requested'].includes(closedStatus)) {
    await recordFinancialException(
      tx,
      {
        orderId,
        paymentRequestId: input.paymentRequestId,
        gatewayTransactionId: input.hypTransactionId,
        amount: payment.payment_amount,
        detail: `Charge succeeded for an order in status ${closedStatus}`,
      },
      'manual_review_required'
    );
  }

  return {
    orderId,
    alreadyProcessed: false,
    duplicateSuccessfulCharge: false,
    fulfillmentDispatchNeeded: true,
    newlyMarkedPaid,
  };
}

export async function runAtomicVerifiedOrderPayment(
  input: AtomicPaymentCommitInput
): Promise<AtomicPaymentCommitResult> {
  const prisma = (await import('../../config/database')).default;
  return prisma.$transaction(async (tx) => commitVerifiedOrderPaymentInTransaction(tx, input), {
    maxWait: 15_000,
    timeout: 30_000,
  });
}