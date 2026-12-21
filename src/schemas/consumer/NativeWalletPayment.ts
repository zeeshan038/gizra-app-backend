import Joi from 'joi';

export const nativeWalletPaymentSchema = Joi.object({
  payment_request_id: Joi.string().uuid().required(),
  wallet_type: Joi.string().valid('google_pay', 'apple_pay').required(),
  /** JSON string from Google Pay PaymentData or Apple Pay { paymentData: ... } */
  wallet_token: Joi.string().trim().min(10).max(120_000).required(),
});