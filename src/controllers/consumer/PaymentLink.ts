import { Request, Response } from 'express';
import { sendApiError, joiFirstMessage } from '../../utils/apiErrorResponse';
import { generatePaymentLinkSchema } from '../../schemas/consumer/PaymentLink';
import { placeOrderSchema } from '../../schemas/consumer/Order';
import { generateOrderPaymentLink } from '../../utils/payment/generatePaymentLink';
import { hyperPayLog } from '../../utils/payment/hyperPayLogger';
import { placeOrderErrorToJsonBody, PlaceOrderError } from './placeOrderLogic';
import {
  CheckoutIdempotencyConflictError,
  resolveCheckoutIdempotency,
} from '../../utils/payment/checkoutIdempotency';
import { startAtomicPaymentFirstCheckout } from '../../utils/payment/hypAtomicCheckoutStart';
import { resolvePaymentRequestForRetry } from '../../utils/payment/hypPaymentRetry';
import { withCheckoutIdempotencyLock } from '../../utils/payment/checkoutIdempotencyLock';
import { isHypEmbedCheckoutEnabled } from '../../utils/payment/hypEmbedCheckoutConfig';
import { isHypNativeWalletCheckoutEnabled } from '../../utils/payment/hypNativeWalletConfig';
import {
  buildPaymentLinkApiResponse,
  resolveCheckoutMode,
  type CheckoutMode,
} from '../../utils/payment/buildPaymentLinkResponse';

function assertEmbedCheckoutAllowed(checkoutMode: CheckoutMode): string | null {
  if (checkoutMode === 'embed' && !isHypEmbedCheckoutEnabled()) {
    return 'Embedded checkout is not enabled on this server';
  }
  if (checkoutMode === 'native_wallet' && !isHypNativeWalletCheckoutEnabled()) {
    return 'Native wallet checkout is not enabled on this server';
  }
  return null;
}

/**
 * @Description Create HyperPay (or other gateway) checkout URL — with or without an existing order
 * @Route POST /api/consumer/order/generate-payment-link
 * @Access Consumer (JWT)
 */
export const generatePaymentLink = async (req: Request, res: Response): Promise<any> => {
  const validated = generatePaymentLinkSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 403, joiFirstMessage(validated.error));
  }

  const userId = Number(req.user?.id);
  if (!userId || req.user?.isGuest) {
    return sendApiError(res, 401, 'Login required');
  }

  const { order_id, payment_method, callback, payment_platform, checkout_mode } = validated.value;

  let checkoutMode: CheckoutMode;
  try {
    checkoutMode = resolveCheckoutMode(checkout_mode, payment_platform);
  } catch {
    return sendApiError(res, 403, 'Invalid checkout_mode');
  }

  const embedBlocked = assertEmbedCheckoutAllowed(checkoutMode);
  if (embedBlocked) {
    return sendApiError(res, 403, embedBlocked);
  }

  const fName = req.user?.f_name ?? '';
  const lName = req.user?.l_name ?? '';
  const name = `${fName} ${lName}`.trim() || 'Customer';

  const payer = {
    name,
    email: req.user?.email ?? 'noemail@guest.com',
    phone: req.user?.phone ?? '0000000000',
  };

  try {
    if (order_id != null && String(order_id).trim() !== '') {
      const orderId = Number(order_id);
      if (!Number.isFinite(orderId) || orderId <= 0) {
        return sendApiError(res, 403, 'Invalid order_id');
      }

      const result = await generateOrderPaymentLink({
        userId,
        orderId,
        paymentMethod: payment_method,
        callback,
        paymentPlatform: payment_platform,
        payer,
      });
      hyperPayLog('generate_payment_link', {
        user_id: userId,
        order_id: orderId,
        payment_method,
        payment_platform,
        payment_request_id: result.payment_id,
        callback,
        flow: 'order_first',
        checkout_mode: checkoutMode,
      });
      return res.status(200).json(
        buildPaymentLinkApiResponse({
          paymentMethod: payment_method,
          paymentRequestId: result.payment_id,
          userId,
          checkoutMode,
          orderId: String(orderId),
        })
      );
    }

    const checkoutValidated = placeOrderSchema.validate(
      { ...req.body, payment_method: 'digital_payment' },
      { stripUnknown: true }
    );
    if (checkoutValidated.error) {
      return sendApiError(res, 400, joiFirstMessage(checkoutValidated.error));
    }

    const checkoutPayload = checkoutValidated.value as Record<string, unknown>;
    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim() || null;

    const respondStarted = (
      started: Awaited<ReturnType<typeof startAtomicPaymentFirstCheckout>>,
      extra?: { idempotentReplay?: boolean }
    ) =>
      res.status(200).json(
        buildPaymentLinkApiResponse({
          paymentMethod: payment_method,
          paymentRequestId: started.payment_request_id,
          userId,
          checkoutMode,
          orderId: started.order_id,
          amount: started.amount,
          pendingOrder: started.pending_order,
          checkoutFlow: 'payment_first',
          nextStep: started.pending_order
            ? 'payment_only_then_backend_auto_activates'
            : 'complete_checkout_payment_after_hyp_success',
          idempotentReplay: extra?.idempotentReplay,
        })
      );

    const runCheckout = async () => {
      const started = await startAtomicPaymentFirstCheckout({
        userId,
        checkoutPayload: checkoutValidated.value,
        checkoutPayloadRecord: checkoutPayload,
        paymentMethod: payment_method,
        callback,
        paymentPlatform: payment_platform,
        payer,
        idempotencyKey,
        userProfile: {
          f_name: req.user?.f_name,
          l_name: req.user?.l_name,
          phone: req.user?.phone,
          email: req.user?.email,
        },
      });

      hyperPayLog('generate_payment_link', {
        user_id: userId,
        restaurant_id: Number(checkoutValidated.value.restaurant_id),
        payment_method,
        payment_platform,
        payment_request_id: started.payment_request_id,
        amount: started.amount,
        callback,
        flow: 'payment_first',
        pending_order: started.pending_order,
        checkout_mode: checkoutMode,
      });

      return respondStarted(started);
    };

    if (idempotencyKey) {
      return withCheckoutIdempotencyLock(userId, idempotencyKey, async () => {
        let replay: Awaited<ReturnType<typeof resolveCheckoutIdempotency>>;
        try {
          replay = await resolveCheckoutIdempotency({
            idempotencyKey,
            userId,
            checkoutPayload,
          });
        } catch (e) {
          if (e instanceof CheckoutIdempotencyConflictError) {
            return sendApiError(res, 409, e.message);
          }
          throw e;
        }
        if (replay.isReplay && replay.paymentRequestId) {
          // A declined attempt is never handed out again; the order is kept.
          const retryPaymentRequestId = await resolvePaymentRequestForRetry(
            replay.paymentRequestId,
            { callback, paymentPlatform: payment_platform }
          );
          return res.status(200).json(
            buildPaymentLinkApiResponse({
              paymentMethod: payment_method,
              paymentRequestId: retryPaymentRequestId,
              userId,
              checkoutMode,
              orderId: replay.orderId,
              pendingOrder: Boolean(replay.orderId),
              checkoutFlow: 'payment_first',
              idempotentReplay: true,
            })
          );
        }
        return runCheckout();
      });
    }

    return runCheckout();
  } catch (e: unknown) {
    if (e instanceof CheckoutIdempotencyConflictError) {
      return sendApiError(res, 409, e.message);
    }
    if (e instanceof PlaceOrderError) {
      return res.status(e.statusCode).json(placeOrderErrorToJsonBody(e));
    }
    const msg = e instanceof Error ? e.message : 'Payment link failed';
    if (msg.includes('not found') || msg.includes(' already paid')) {
      return sendApiError(res, 404, msg);
    }
    return sendApiError(res, 500, msg);
  }
};