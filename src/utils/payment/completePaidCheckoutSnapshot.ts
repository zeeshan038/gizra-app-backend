import prisma from '../../config/database';
import { markAbandonedCartRecovered } from '../analytics/abandonedCart';
import type { PlaceOrderInput } from '../../schemas/consumer/Order';
import {
  clearCartAfterOrder,
  executePlaceOrder,
  PlaceOrderError,
} from '../../controllers/consumer/placeOrderLogic';
import { getStoredCheckoutPayload } from './checkoutPayment';
import { findPaymentRequestById, type PaymentRequestRow } from './paymentRequestRepository';
import {
  assessLegacyCheckoutRecoveryEligibility,
  recordManualReviewException,
} from './hypCheckoutRecoveryEligibility';
import { finalizePaidCheckoutOrderLinkInTx } from './hypAtomicLegacyCheckoutLink';

/**
 * Idempotent: creates the marketplace order from a paid `order_checkout` snapshot, or returns existing order.
 */
export async function completePaidCheckoutSnapshot(params: {
  payment: PaymentRequestRow;
  userId: number;
  userProfile?: {
    f_name?: string | null;
    l_name?: string | null;
    phone?: string | null;
    email?: string | null;
    wallet_balance?: unknown;
  };
}): Promise<{ orderId: bigint; created: boolean }> {
  const { payment, userId } = params;

  const eligibility = await assessLegacyCheckoutRecoveryEligibility(payment);
  if (!eligibility.eligible) {
    if (eligibility.manualReview) {
      await recordManualReviewException(payment, eligibility.reason);
    }
    throw new PlaceOrderError(eligibility.reason, 403, 'checkout_recovery');
  }

  if (payment.attribute === 'order' && payment.attribute_id && /^\d+$/.test(payment.attribute_id)) {
    const existingId = BigInt(payment.attribute_id);
    const existing = await prisma.orders.findFirst({
      where: { id: existingId, user_id: userId },
    });
    if (existing) {
      return { orderId: existingId, created: false };
    }
  }

  const stored = getStoredCheckoutPayload(payment);
  if (!stored) {
    throw new PlaceOrderError('Checkout snapshot missing on payment request', 403, 'checkout_snapshot');
  }

  const orderPayload: PlaceOrderInput = {
    ...stored,
    payment_method: 'digital_payment',
    payment_request_id: payment.id,
  };

  const createOrder = () => prisma.$transaction(
    async (tx) => {
      const placed = await executePlaceOrder({
        payload: orderPayload,
        userId,
        isGuest: false,
        user: params.userProfile,
        dbTx: tx,
        deferPostCommitSideEffects: true,
      });

      if (!placed.order) {
        throw new PlaceOrderError('Order could not be created from paid checkout', 500, 'order_error');
      }

      await finalizePaidCheckoutOrderLinkInTx(tx, {
        paymentRequestId: payment.id,
        orderId: placed.order.id,
        userId,
      });

      return { orderId: placed.order.id, postCommitCart: placed.postCommitCart, created: true };
    },
    { maxWait: 20_000, timeout: 120_000 }
  );

  let txResult: Awaited<ReturnType<typeof createOrder>>;
  try {
    txResult = await createOrder();
  } catch (e) {
    // The app and the background worker can complete the same payment at once; the loser is
    // rolled back and must report the winner's order, not an error.
    const linked = await findPaymentRequestById(payment.id);
    if (linked?.attribute === 'order' && /^\d+$/.test(linked.attribute_id ?? '')) {
      return { orderId: BigInt(linked.attribute_id!), created: false };
    }
    throw e;
  }

  if (txResult.postCommitCart) {
    await clearCartAfterOrder(txResult.postCommitCart);
  }
  await markAbandonedCartRecovered({ userId, isGuest: false, orderId: txResult.orderId });

  return { orderId: txResult.orderId, created: txResult.created };
}