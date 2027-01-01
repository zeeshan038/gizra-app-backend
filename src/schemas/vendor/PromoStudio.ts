import Joi from 'joi';
import {
  PROMO_BANNER_LANGUAGES,
  PROMO_FOOTER_TEXT_MAX,
  PROMO_HEADLINE_MAX,
  PROMO_SUPPORTING_TEXT_MAX,
} from '../../utils/promoStudio/bannerLanguage';

const bannerTextFields = {
  supporting_text: Joi.string().trim().max(PROMO_SUPPORTING_TEXT_MAX).allow('', null).optional(),
  footer_text: Joi.string().trim().max(PROMO_FOOTER_TEXT_MAX).allow('', null).optional(),
  language: Joi.string().valid(...PROMO_BANNER_LANGUAGES).optional(),
};

export const vendorPromoStudioDraftBodySchema = Joi.object({
  headline: Joi.string().trim().min(1).max(PROMO_HEADLINE_MAX).required(),
  ...bannerTextFields,
});

export const vendorPromoStudioDraftPatchSchema = Joi.object({
  headline: Joi.string().trim().min(1).max(PROMO_HEADLINE_MAX).optional(),
  duration_days: Joi.number().integer().min(1).max(365).optional(),
  banner_mentions_discount: Joi.boolean().optional(),
  /** null removes the campaign discount. */
  promo_discount_type: Joi.string().valid('percent', 'amount').allow(null).optional(),
  promo_discount_value: Joi.number().greater(0).max(100000).precision(2).allow(null).optional(),
  promo_scope: Joi.string().valid('product', 'restaurant').allow(null).optional(),
  ...bannerTextFields,
}).min(1);

export const vendorPromoStudioBannerUploadSchema = Joi.object({
  mentions_discount: Joi.boolean().default(false),
});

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