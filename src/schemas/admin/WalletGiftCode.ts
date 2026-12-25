import Joi from 'joi';

export const adminGiftCodeListQuerySchema = Joi.object({
  search: Joi.string().trim().max(100).optional().allow('').empty(''),
  status: Joi.string().valid('enabled', 'disabled').optional().empty(''),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(25),
});

export const adminGiftCodeCreateSchema = Joi.object({
  code: Joi.string()
    .trim()
    .uppercase()
    .pattern(/^[A-Z0-9-]{6,32}$/)
    .required()
    .messages({ 'string.pattern.base': '"code" must be 6-32 letters, digits or dashes' }),
  description: Joi.string().trim().max(255).optional().allow('', null),
  credit_amount: Joi.number().min(0.01).max(999999.99).precision(2).strict().required(),
  /** Omit for permanent credit. */
  credit_valid_days: Joi.number().integer().min(1).max(3650).optional().allow(null),
  expires_at: Joi.date().iso().optional().allow(null),
  usage_limit: Joi.number().integer().min(1).max(1_000_000).required(),
  zone_id: Joi.number().integer().positive().optional().allow(null),
  /** Omit or send empty to allow every customer. */
  customer_ids: Joi.array().items(Joi.number().integer().positive()).max(1000).optional().allow(null),
});
