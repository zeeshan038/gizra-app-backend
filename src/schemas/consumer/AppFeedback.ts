import Joi from 'joi';

export const submitAppFeedbackSchema = Joi.object({
  rating: Joi.number().integer().min(1).max(5).required().messages({
    'number.min': 'Rating must be between 1 and 5',
    'number.max': 'Rating must be between 1 and 5',
    'any.required': 'Rating is required',
  }),
  comment: Joi.string().trim().max(1000).allow('', null).optional(),
  platform: Joi.string().valid('android', 'ios').required().messages({
    'any.only': 'Platform must be android or ios',
    'any.required': 'Platform is required',
  }),
  app_version: Joi.string().trim().max(32).allow('', null).optional(),
});

export const recordReviewPromptSchema = Joi.object({
  platform: Joi.string().valid('android', 'ios').required().messages({
    'any.only': 'Platform must be android or ios',
    'any.required': 'Platform is required',
  }),
});
