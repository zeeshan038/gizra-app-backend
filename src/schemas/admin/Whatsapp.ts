import Joi from 'joi';

export const adminWhatsappBroadcastPreviewSchema = Joi.object({
  audience: Joi.string().valid('all', 'specific').default('all'),
  zone_id: Joi.number().integer().positive().optional().allow(null),
  customer_ids: Joi.array().items(Joi.number().integer().positive()).optional(),
  locale: Joi.string().valid('he', 'en').optional(),
  promotional_text: Joi.string().trim().max(1000).optional().allow(''),
  coupon_code: Joi.string().trim().max(100).optional().allow('', null),
  expiry_date: Joi.string().trim().max(64).optional().allow('', null),
  media_url: Joi.string().trim().uri().max(1024).optional().allow('', null),
});

export const adminWhatsappBroadcastSendSchema = Joi.object({
  audience: Joi.string().valid('all', 'specific').default('all'),
  zone_id: Joi.number().integer().positive().optional().allow(null),
  customer_ids: Joi.when('audience', {
    is: 'specific',
    then: Joi.array().items(Joi.number().integer().positive()).min(1).required(),
    otherwise: Joi.array().items(Joi.number().integer().positive()).optional(),
  }),
  locale: Joi.string().valid('he', 'en').default('he'),
  promotional_text: Joi.string().trim().max(1000).required(),
  coupon_code: Joi.string().trim().max(100).optional().allow('', null),
  expiry_date: Joi.string().trim().max(64).optional().allow('', null),
  media_url: Joi.string().trim().uri().max(1024).optional().allow('', null),
});

export const adminWhatsappCouponWinnerSchema = Joi.object({
  user_id: Joi.number().integer().positive().required(),
  coupon_id: Joi.number().integer().positive().required(),
  locale: Joi.string().valid('he', 'en').optional(),
});
