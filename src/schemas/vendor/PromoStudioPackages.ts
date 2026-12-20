import Joi from 'joi';

export const vendorPackagePurchaseSchema = Joi.object({
  package_slug: Joi.string().trim().min(1).max(64).required(),
  idempotency_key: Joi.string().trim().min(8).max(191).required(),
  settlement_deduction_consent: Joi.boolean().valid(true).required(),
});

export const vendorPackageListQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(25),
});