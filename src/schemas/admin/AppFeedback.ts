import Joi from 'joi';

export const listAppFeedbackQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
  rating: Joi.number().integer().min(1).max(5).optional(),
  rating_lte: Joi.number().integer().min(1).max(5).optional(),
  platform: Joi.string().valid('android', 'ios').optional(),
  status: Joi.string().valid('pending', 'resolved').optional(),
  date_from: Joi.string().isoDate().optional(),
  date_to: Joi.string().isoDate().optional(),
  search: Joi.string().trim().max(100).optional(),
});

export const updateFeedbackStatusSchema = Joi.object({
  status: Joi.string().valid('pending', 'resolved').required().messages({
    'any.only': 'Status must be pending or resolved',
    'any.required': 'Status is required',
  }),
});
