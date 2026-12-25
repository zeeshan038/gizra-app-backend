import type { Prisma } from '@prisma/client';
import { getBusinessSettingFlag } from '../consumer/businessSettings';
import { createWalletTransaction } from '../consumer/walletTransactions';
import { ledgerIdempotencyKey } from './constants';
import { lockCustomerWalletUser, toMilli, fromMilli } from './customerWalletService';

type Tx = Prisma.TransactionClient;

export class OrderStatusConflictError extends Error {
  readonly statusCode = 409;
  constructor(message = 'Order was updated by someone else. Refresh and try again.') {
    super(message);
    this.name = 'OrderStatusConflictError';
  }
}

export const refundIdempotencyKey = (orderId: bigint | number) =>
  ledgerIdempotencyKey('credit', 'order_refund', String(orderId));

/**
 * Call first in any transaction that changes an order's status. Locks the order and rejects
 * the change if its status moved since it was read, so an order cannot be both delivered and
 * refunded, or revived after its wallet payment was returned.
 */
export async function lockOrderForStatusChange(
  tx: Tx,
  order: { id: bigint; order_status: string },
  nextStatus: string
): Promise<void> {
  const [row] = await tx.$queryRaw<Array<{ order_status: string }>>`
    SELECT order_status FROM orders WHERE id = ${order.id} FOR UPDATE
  `;
  if (!row || row.order_status !== order.order_status) throw new OrderStatusConflictError();

  if (row.order_status === 'canceled' && nextStatus !== 'canceled') {
    const refunded = await tx.wallet_ledger_idempotency.findUnique({
      where: { idempotency_key: refundIdempotencyKey(order.id) },
      select: { id: true },
    });
    if (refunded) {
      throw new OrderStatusConflictError(
        'This order was canceled and refunded to the wallet, so it cannot be reopened.'
      );
    }
  }
}

export type OrderWalletRefundResult = {
  /** Wallet money still owed for this order before this call. */
  eligible: number;
  /** Amount credited by this call. */
  refunded: number;
  /** True once the wallet part of the order has been returned, now or earlier. */
  settled: boolean;
};

/**
 * Returns the wallet-paid part of a canceled order, once. Every cancellation path calls this
 * inside the transaction that cancels the order, so both commit or neither does.
 * Card payments are never credited here.
 */
export async function refundCanceledOrderToWallet(
  tx: Tx,
  order: {
    id: bigint;
    user_id: unknown;
    is_guest: boolean | null;
    order_status: string;
    delivered: Date | null;
  }
): Promise<OrderWalletRefundResult> {
  const none = { eligible: 0, refunded: 0, settled: false };
  const userId = Number(order.user_id);
  if (order.is_guest || !Number.isInteger(userId) || userId <= 0) return none;
  // After delivery the restaurant has been paid; that needs a staff decision.
  if (order.order_status !== 'canceled' || order.delivered) return none;

  await lockCustomerWalletUser(tx, userId);

  // The ledger is the proof of what the wallet paid (also covers pre-bucket orders).
  const where = { user_id: userId, delivery_man_id: null, reference: String(order.id) };
  const [paid, returned, user] = await Promise.all([
    tx.wallet_transactions.aggregate({
      where: { ...where, transaction_type: { in: ['order_place', 'partial_payment'] } },
      _sum: { debit: true },
    }),
    tx.wallet_transactions.aggregate({
      where: { ...where, transaction_type: 'order_refund' },
      _sum: { credit: true },
    }),
    tx.users.findUnique({ where: { id: BigInt(userId) }, select: { id: true } }),
  ]);
  const paidMilli = toMilli(paid._sum.debit ?? 0);
  const owedMilli = paidMilli - toMilli(returned._sum.credit ?? 0);
  if (paidMilli <= 0n || !user) return none;
  if (owedMilli <= 0n) return { eligible: 0, refunded: 0, settled: true };

  const eligible = fromMilli(owedMilli);
  if (!(await getBusinessSettingFlag('wallet_add_refund'))) {
    return { eligible, refunded: 0, settled: false };
  }
  await createWalletTransaction(tx, {
    userId,
    amount: eligible,
    transactionType: 'order_refund',
    reference: String(order.id),
    idempotencyKey: refundIdempotencyKey(order.id),
    // This is the customer's own money, so return it even if the wallet was disabled since.
    skipStatusCheck: true,
  });
  return { eligible, refunded: eligible, settled: true };
}
