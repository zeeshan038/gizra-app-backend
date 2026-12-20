import Joi from 'joi';

export const vendorPromoStudioDraftBodySchema = Joi.object({
  headline: Joi.string().trim().min(1).max(35).required(),
});

export const vendorPromoStudioDraftPatchSchema = Joi.object({
  headline: Joi.string().trim().min(1).max(35).optional(),
  duration_days: Joi.number().integer().min(1).max(365).optional(),
}).min(1);

export const vendorPromoStudioListQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

export const vendorPromoStudioHeadlineSchema = Joi.object({
  headline: Joi.string().trim().min(1).max(35).required(),
});

export const vendorPromoStudioDishFoodSchema = Joi.object({
  food_id: Joi.number().integer().positive().required(),
});

export const vendorPromoStudioDishPhotoFieldsSchema = Joi.object({
  food_id: Joi.number().integer().positive().optional(),
});

export const vendorPromoStudioDeleteBodySchema = Joi.object({
  reason: Joi.string().trim().max(500).allow('').optional(),
});