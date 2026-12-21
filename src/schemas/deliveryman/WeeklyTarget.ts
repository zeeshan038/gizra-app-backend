import Joi from 'joi';

export const dmWeeklyExplanationSchema = Joi.object({
  explanation: Joi.string().trim().min(10).max(4000).required(),
});