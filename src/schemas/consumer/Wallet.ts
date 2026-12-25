import Joi from 'joi';

export const walletTransactionsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).default(10),
  offset: Joi.number().integer().min(1).default(1),
  type: Joi.string()
    .valid('order', 'loyalty_point', 'add_fund', 'referrer', 'CashBack', 'gift_code')
    .optional(),
});

/** Largest value `wallet_payments.amount` (DECIMAL(8,2)) can store. */
export const WALLET_TOP_UP_MAX_AMOUNT = 999999.99;

// `.precision(2)` would silently round, so reject extra decimals explicitly.
const topUpAmount = Joi.number()
  .positive()
  .max(WALLET_TOP_UP_MAX_AMOUNT)
  .custom((value: number, helpers) =>
    Number(value.toFixed(2)) === value ? value : helpers.error('number.twoDecimals')
  )
  .messages({ 'number.twoDecimals': '"amount" must have at most 2 decimal places' })
  .required();

export const walletNativeTopUpSchema = Joi.object({ amount: topUpAmount });

export const walletGiftCodeRedeemSchema = Joi.object({
  code: Joi.string().trim().uppercase().max(32).required(),
});

export const walletAddFundSchema = Joi.object({
  amount: topUpAmount,
  payment_method: Joi.string().valid('hyper_pay').default('hyper_pay'),
  callback: Joi.string().trim().required(),
  payment_platform: Joi.string().valid('app', 'web').default('app'),
});

export const loyaltyTransferSchema = Joi.object({
  point: Joi.number().integer().min(1).required(),
  reference: Joi.string().max(191).optional().allow(''),
  /** Same value on a retry returns the first result instead of converting again. */
  idempotency_key: Joi.string().trim().max(100).optional().allow(''),
});

export const loyaltyTransactionsQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).default(10),
  offset: Joi.number().integer().min(1).default(1),
});

export const cashbackAmountQuerySchema = Joi.object({
  amount: Joi.number().min(0).required(),
  customer_id: Joi.alternatives(Joi.number(), Joi.string()).optional(),
});
