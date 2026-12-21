import Joi from 'joi';

const whatsappLocale = Joi.string().valid('he', 'en').default('he');

export const adminRestaurantWhatsappOrderNotifySchema = Joi.object({
  enabled: Joi.boolean().default(true),
  phone_primary: Joi.string().trim().allow('', null).max(32).optional(),
  phone_secondary: Joi.string().trim().allow('', null).max(32).optional(),
  locale_primary: whatsappLocale,
  locale_secondary: whatsappLocale,
});

export const adminSuperAdminRecipientSchema = Joi.object({
  phone: Joi.string().trim().min(9).max(32).required(),
  locale: whatsappLocale,
  enabled: Joi.boolean().default(true),
});

export const adminSuperAdminWhatsappOrderNotifySchema = Joi.object({
  enabled: Joi.boolean().default(false),
  recipients: Joi.array().items(adminSuperAdminRecipientSchema).max(10).default([]),
  stuck_order_alerts_enabled: Joi.boolean().optional(),
  restaurant_confirm_pending_minutes: Joi.number().integer().min(1).max(120).optional(),
  driver_unassigned_minutes: Joi.number().integer().min(1).max(180).optional(),
  driver_whatsapp_notifications_enabled: Joi.boolean().optional(),
  restaurant_whatsapp_notifications_enabled: Joi.boolean().optional(),
});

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

export const adminWhatsappAppReviewSettingsSchema = Joi.object({
  panel_enabled: Joi.boolean().required(),
  delay_minutes: Joi.number().integer().min(1).max(24 * 60).required(),
  cooldown_days: Joi.number().integer().min(1).max(365).required(),
});
