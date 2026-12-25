import Joi from 'joi';

export const adminCustomerListQuerySchema = Joi.object({
  search: Joi.string().trim().max(200).optional().allow(''),
  filter: Joi.string().valid('all', 'active', 'blocked', 'new').optional().default('all'),
  order_wise: Joi.string()
    .valid('top', 'least', 'latest', 'oldest', 'order_amount')
    .optional(),
  zone_id: Joi.number().integer().optional(),
  order_date_from: Joi.string().isoDate().optional(),
  order_date_to: Joi.string().isoDate().optional(),
  join_date_from: Joi.string().isoDate().optional(),
  join_date_to: Joi.string().isoDate().optional(),
  show_limit: Joi.number().integer().min(1).optional(),
  page: Joi.number().integer().min(1).optional().default(1),
  limit: Joi.number().integer().min(1).max(100).optional().default(25),
});

export const adminSubscriberListQuerySchema = Joi.object({
  search: Joi.string().trim().max(200).optional().allow(''),
  filter: Joi.string().valid('oldest', 'latest').optional(),
  join_date_from: Joi.string().isoDate().optional(),
  join_date_to: Joi.string().isoDate().optional(),
  show_limit: Joi.number().integer().min(1).optional(),
  page: Joi.number().integer().min(1).optional().default(1),
  limit: Joi.number().integer().min(1).max(100).optional().default(25),
});

export const adminWalletReportQuerySchema = Joi.object({
  from: Joi.string().isoDate().optional(),
  to: Joi.string().isoDate().optional(),
  transaction_type: Joi.string().max(191).optional().allow(''),
  customer_id: Joi.number().integer().optional(),
  page: Joi.number().integer().min(1).optional().default(1),
  limit: Joi.number().integer().min(1).max(100).optional().default(25),
});

export const adminAddFundSchema = Joi.object({
  customer_id: Joi.number().integer().required(),
  amount: Joi.number().min(0.01).max(999999.99).required(),
  referance: Joi.string().max(191).optional().allow('', null),
  idempotency_key: Joi.string().trim().max(191).optional().allow('', null),
});

// Strict: more than 2 decimals is rejected instead of silently rounded.
const walletAmount = Joi.number().min(0.01).max(999999.99).precision(2).strict().required();
const walletReason = Joi.string().trim().min(3).max(500).required();
const walletIdempotencyKey = Joi.string().trim().min(8).max(191).required();
const walletCreditType = Joi.string().valid('permanent', 'promotional');
/** Only promotional credit may expire. Whether it is in the future is checked when crediting. */
const walletExpiresAt = Joi.date()
  .iso()
  .allow(null)
  .when('credit_type', { is: 'promotional', otherwise: Joi.valid(null) })
  .messages({ 'any.only': '"expires_at" is only allowed for promotional credit' });

export const adminWalletCreditSchema = Joi.object({
  amount: walletAmount,
  reason: walletReason,
  credit_type: walletCreditType.default('permanent'),
  expires_at: walletExpiresAt,
  idempotency_key: walletIdempotencyKey,
});

export const adminWalletDebitSchema = Joi.object({
  amount: walletAmount,
  reason: walletReason,
  idempotency_key: walletIdempotencyKey,
});

const bulkRecipients = {
  customer_ids: Joi.array().items(Joi.number().integer().positive()).min(1).max(1000),
  zone_id: Joi.number().integer().positive(),
};

export const adminWalletBulkPreviewSchema = Joi.object({
  ...bulkRecipients,
  amount: walletAmount,
}).xor('customer_ids', 'zone_id');

export const adminWalletBulkCreditSchema = Joi.object({
  ...bulkRecipients,
  amount: walletAmount,
  reason: walletReason,
  credit_type: walletCreditType.default('promotional'),
  expires_at: walletExpiresAt,
  idempotency_key: walletIdempotencyKey,
  preview_token: Joi.string().hex().length(64).required(),
}).xor('customer_ids', 'zone_id');

export const adminWalletBonusCreateSchema = Joi.object({
  title: Joi.string().trim().max(191).required(),
  description: Joi.string().trim().max(500).optional().allow('', null),
  bonus_type: Joi.string().valid('percentage', 'amount').required(),
  bonus_amount: Joi.number().min(0).required(),
  minimum_add_amount: Joi.number().min(0).required(),
  maximum_bonus_amount: Joi.number().min(0).optional(),
  start_date: Joi.string().isoDate().required(),
  end_date: Joi.string().isoDate().required(),
  translations: Joi.object().pattern(Joi.string(), Joi.object({
    title: Joi.string().max(191).optional(),
    description: Joi.string().max(500).optional(),
  })).optional(),
});
