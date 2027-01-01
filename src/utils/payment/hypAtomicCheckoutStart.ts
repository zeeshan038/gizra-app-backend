import type { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { executePlaceOrder, clearCartAfterOrder } from '../../controllers/consumer/placeOrderLogic';
import type { PlaceOrderInput } from '../../schemas/consumer/Order';
import { getBusinessSetting } from '../consumer/businessSettings';
import { createPaymentRequestInTx, type CreatePaymentRequestInput } from './paymentRequestRepository';
import { saveCheckoutIdempotencyInTx } from './checkoutIdempotency';
import type { CheckoutPricingSnapshot } from './checkoutPricingSnapshot';
import { getPaymentPublicBaseUrl } from './hyperPayConfig';
import { isHypPendingOrderCheckoutEnabled } from './hypPaymentReliabilityConfig';

const GATEWAY_ROUTE: Record<string, string> = {
  hyper_pay: '/payment/hyperpay/pay',
};

export type CheckoutStartResult = {
  redirect_link: string;
  payment_request_id: string;
  order_id?: string;
  amount: number;
  pending_order: boolean;
};

async function buildCheckoutPaymentInput(params: {
  userId: number;
  restaurantId: number;
  orderAmount: number;
  paymentMethod: string;
  callback: string;
  paymentPlatform: 'app' | 'web';
  payer: { name: string; email: string; phone: string };
  checkoutPayload?: Record<string, unknown>;
  pendingOrderId?: string;
  pricingSnapshot?: CheckoutPricingSnapshot;
}): Promise<CreatePaymentRequestInput> {
  const [businessName, logoSetting, currencyCode] = await Promise.all([
    getBusinessSetting('business_name'),
    getBusinessSetting('logo'),
    getBusinessSetting('currency'),
  ]);
  const usePendingOrder = Boolean(params.pendingOrderId);
  return {
    payer_id: String(params.userId),
    receiver_id: String(params.restaurantId),
    payment_amount: params.orderAmount,
    success_hook: 'order_place',
    failure_hook: 'order_failed',
    currency_code: (currencyCode ?? 'ILS').toUpperCase(),
    payment_method: params.paymentMethod,
    additional_data: {
      business_name: businessName,
      business_logo: logoSetting,
      checkout_flow: usePendingOrder ? 'payment_first_pending_order' : 'payment_first',
      ...(params.checkoutPayload ? { checkout_payload: params.checkoutPayload } : {}),
      ...(params.pricingSnapshot ? { pricing_snapshot: params.pricingSnapshot } : {}),
    },
    payer_information: {
      name: params.payer.name,
      email: params.payer.email,
      phone: params.payer.phone,
    },
    receiver_information: { name: 'receiver_name', image: 'example.png' },
    external_redirect_link: params.callback,
    attribute: usePendingOrder ? 'order' : 'order_checkout',
    attribute_id: params.pendingOrderId,
    payment_platform: params.paymentPlatform,
  };
}

function redirectLink(base: string, paymentMethod: string, paymentId: string): string {
  const route = GATEWAY_ROUTE[paymentMethod];
  if (!route) throw new Error(`Payment method ${paymentMethod} is not supported`);
  return `${base}${route}?payment_id=${paymentId}`;
}

export type PostCommitCartClear = {
  userId: number;
  isGuest: boolean;
  isBuyNow: boolean;
  cartIds: bigint[];
};

/**
 * Pending order + payment request (+ optional idempotency) in one DB transaction.
 */
export async function startAtomicPaymentFirstCheckout(params: {
  userId: number;
  checkoutPayload: PlaceOrderInput;
  checkoutPayloadRecord: Record<string, unknown>;
  paymentMethod: string;
  callback: string;
  paymentPlatform: 'app' | 'web';
  payer: { name: string; email: string; phone: string };
  userProfile: {
    f_name?: string | null;
    l_name?: string | null;
    phone?: string | null;
    email?: string | null;
    wallet_balance?: unknown;
  };
  idempotencyKey?: string | null;
}): Promise<CheckoutStartResult & { postCommitCart?: PostCommitCartClear }> {
  const base = getPaymentPublicBaseUrl();
  const pendingOrderEnabled = await isHypPendingOrderCheckoutEnabled();
  const restaurantId = Number(params.checkoutPayload.restaurant_id);

  if (pendingOrderEnabled) {
    const result = await prisma.$transaction(
      async (tx: Prisma.TransactionClient) => {
        const quoted = await executePlaceOrder({
          payload: params.checkoutPayload,
          userId: params.userId,
          isGuest: false,
          user: params.userProfile,
          dryRun: false,
          fulfillmentHold: true,
          dbTx: tx,
          deferPostCommitSideEffects: true,
        });
        if (!quoted.order) {
          throw new Error('Could not create pending checkout order');
        }
        const pendingOrderId = quoted.order.id.toString();
        const orderAmount = Number(quoted.order.order_amount) || quoted.orderAmount;
        const paymentInput = await buildCheckoutPaymentInput({
          userId: params.userId,
          restaurantId,
          orderAmount,
          paymentMethod: params.paymentMethod,
          callback: params.callback,
          paymentPlatform: params.paymentPlatform,
          payer: params.payer,
          checkoutPayload: params.checkoutPayloadRecord,
          pendingOrderId,
        });
        const paymentId = await createPaymentRequestInTx(tx, paymentInput);
        if (params.idempotencyKey) {
          await saveCheckoutIdempotencyInTx(tx, {
            idempotencyKey: params.idempotencyKey,
            userId: params.userId,
            checkoutPayload: params.checkoutPayloadRecord,
            paymentRequestId: paymentId,
            orderId: pendingOrderId,
          });
        }
        return {
          paymentId,
          pendingOrderId,
          orderAmount,
          postCommitCart: quoted.postCommitCart,
        };
      },
      { maxWait: 20_000, timeout: 120_000 }
    );

    if (result.postCommitCart) {
      await clearCartAfterOrder(result.postCommitCart);
      const { markAbandonedCartRecovered } = await import('../analytics/abandonedCart');
      void markAbandonedCartRecovered({
        userId: params.userId,
        isGuest: false,
        orderId: BigInt(result.pendingOrderId),
      });
    }

    return {
      redirect_link: redirectLink(base, params.paymentMethod, result.paymentId),
      payment_request_id: result.paymentId,
      order_id: result.pendingOrderId,
      amount: result.orderAmount,
      pending_order: true,
      postCommitCart: result.postCommitCart,
    };
  }

  const quoted = await executePlaceOrder({
    payload: params.checkoutPayload,
    userId: params.userId,
    isGuest: false,
    user: params.userProfile,
    dryRun: true,
    fulfillmentHold: false,
  });
  const { pricingSnapshot } = quoted;
  if (!pricingSnapshot) {
    throw new Error('Could not calculate checkout price');
  }

  const paymentResult = await prisma.$transaction(
    async (tx) => {
      const paymentInput = await buildCheckoutPaymentInput({
        userId: params.userId,
        restaurantId,
        orderAmount: quoted.orderAmount,
        paymentMethod: params.paymentMethod,
        callback: params.callback,
        paymentPlatform: params.paymentPlatform,
        payer: params.payer,
        checkoutPayload: params.checkoutPayloadRecord,
        pricingSnapshot,
      });
      const paymentId = await createPaymentRequestInTx(tx, paymentInput);
      if (params.idempotencyKey) {
        await saveCheckoutIdempotencyInTx(tx, {
          idempotencyKey: params.idempotencyKey,
          userId: params.userId,
          checkoutPayload: params.checkoutPayloadRecord,
          paymentRequestId: paymentId,
          orderId: null,
        });
      }
      return paymentId;
    },
    { maxWait: 10_000, timeout: 30_000 }
  );

  return {
    redirect_link: redirectLink(base, params.paymentMethod, paymentResult),
    payment_request_id: paymentResult,
    amount: quoted.orderAmount,
    pending_order: false,
  };
}
