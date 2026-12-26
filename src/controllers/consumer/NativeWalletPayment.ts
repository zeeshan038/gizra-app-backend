import { Request, Response } from 'express';
import { sendApiError, joiFirstMessage } from '../../utils/apiErrorResponse';
import { nativeWalletPaymentSchema } from '../../schemas/consumer/NativeWalletPayment';
import { isHypNativeWalletCheckoutEnabled } from '../../utils/payment/hypNativeWalletConfig';
import { processNativeWalletPayment } from '../../utils/payment/processNativeWalletPayment';

/**
 * Charge a started checkout with Hyp Soft API + WalletToken (native Google Pay / Apple Pay).
 * @Route POST /api/consumer/order/hyperpay/native-wallet
 * @Access Consumer (JWT)
 */
export const submitNativeWalletPayment = async (req: Request, res: Response): Promise<any> => {
  if (!isHypNativeWalletCheckoutEnabled()) {
    return sendApiError(res, 403, 'Native wallet checkout is not enabled on this server');
  }

  const validated = nativeWalletPaymentSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return sendApiError(res, 403, joiFirstMessage(validated.error));
  }

  const userId = Number(req.user?.id);
  if (!userId || req.user?.isGuest) {
    return sendApiError(res, 401, 'Login required');
  }

  const idempotencyKey =
    typeof req.headers['idempotency-key'] === 'string'
      ? req.headers['idempotency-key'].trim()
      : undefined;

  const { payment_request_id, wallet_type, wallet_token } = validated.value;

  const result = await processNativeWalletPayment({
    paymentRequestId: payment_request_id,
    userId,
    walletType: wallet_type,
    walletToken: wallet_token,
    idempotencyKey,
    purpose: 'order',
  });

  if (!result.ok && result.status === 'error') {
    return sendApiError(res, result.httpStatus, result.message);
  }

  if (!result.ok && result.status === 'unresolved') {
    return res.status(409).json({
      status: false,
      msg: result.message,
      payment_request_id: result.payment_request_id,
      payment_status: 'unresolved',
    });
  }

  if (!result.ok) {
    return res.status(402).json({
      status: false,
      msg: result.message,
      payment_request_id: result.payment_request_id,
      payment_status: 'failed',
    });
  }

  return res.status(200).json({
    status: true,
    msg: 'Payment successful',
    payment_request_id: result.payment_request_id,
    payment_status: 'confirmed',
    order_id: result.order_id,
  });
};