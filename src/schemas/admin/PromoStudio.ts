import Joi from 'joi';

const campaignStatus = Joi.string().valid('draft', 'pending', 'active', 'rejected', 'expired');

export const adminPromoStudioListQuerySchema = Joi.object({
  status: campaignStatus.optional(),
  restaurant_id: Joi.number().integer().positive().optional(),
  search: Joi.string().trim().max(100).optional(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(25),
  pinned_only: Joi.boolean().optional(),
});

export const adminPromoStudioDeleteBodySchema = Joi.object({
  reason: Joi.string().trim().max(500).allow('').optional(),
});

export const adminPromoStudioRejectBodySchema = Joi.object({
  reason: Joi.string().trim().min(1).max(500).required(),
});

export const adminPromoStudioPinBodySchema = Joi.object({
  pinned: Joi.boolean().required(),
});

export const adminPromoStudioBonusBodySchema = Joi.object({
  restaurant_id: Joi.number().integer().positive().required(),
  amount: Joi.number().integer().min(1).max(100).required(),
  idempotency_key: Joi.string().trim().min(8).max(191).required(),
  /** Reason for the grant, stored on the ledger row (column limit 255). */
  note: Joi.string().trim().min(1).max(255).required(),
});

export const adminPromoStudioSettingsPatchSchema = Joi.object({
  enabled: Joi.boolean().optional(),
  default_free_credits: Joi.number().integer().min(1).max(100).optional(),
  default_campaign_duration_days: Joi.number().integer().min(1).max(365).optional(),
  max_active_banners: Joi.number().integer().min(1).max(50).optional(),
  vat_rate_bps: Joi.number().integer().min(0).max(10000).optional(),
  purchase_requires_approval: Joi.boolean().optional(),
  campaign_discounts_enabled: Joi.boolean().optional(),
  campaign_discount_restaurant_ids: Joi.array()
    .items(Joi.number().integer().positive())
    .max(500)
    .unique()
    .optional(),
}).min(1);

export const adminPromoStudioPackagePatchSchema = Joi.object({
  name: Joi.string().trim().min(1).max(120).optional(),
  credits: Joi.number().integer().min(1).max(100).optional(),
  net_price_agorot: Joi.number().integer().min(0).max(100_000_000).optional(),
  is_most_popular: Joi.boolean().optional(),
  is_active: Joi.boolean().optional(),
  sort_order: Joi.number().integer().min(0).max(1000).optional(),
}).min(1);

export const adminPromoStudioPurchaseRejectSchema = Joi.object({
  reason: Joi.string().trim().min(1).max(500).required(),
});

export const adminPromoStudioManualPackageGrantSchema = Joi.object({
  restaurant_id: Joi.number().integer().positive().required(),
  package_slug: Joi.string().trim().min(1).max(64).required(),
  idempotency_key: Joi.string().trim().min(8).max(191).required(),
  waive_settlement_deduction: Joi.boolean().default(false),
});