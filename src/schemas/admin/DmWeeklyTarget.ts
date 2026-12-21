import Joi from 'joi';
import { EXEMPTION_REASONS } from '../../utils/deliveryman/weeklyTarget/constants';

export const adminDmWeeklySettingsSchema = Joi.object({
  feature_enabled: Joi.boolean().optional(),
  enforcement_enabled: Joi.boolean().optional(),
  target_deliveries: Joi.number().valid(5, 6).optional(),
}).min(1);

export const adminDmWeeklyUnlockSchema = Joi.object({
  reason: Joi.string().trim().min(3).max(500).required(),
});

export const adminDmWeeklyExemptionSchema = Joi.object({
  delivery_man_id: Joi.number().integer().positive().required(),
  reason: Joi.string()
    .valid(...EXEMPTION_REASONS)
    .required(),
  exempt_starts_at: Joi.date().iso().required(),
  exempt_ends_at: Joi.date().iso().greater(Joi.ref('exempt_starts_at')).required(),
  admin_notes: Joi.string().trim().max(2000).allow('', null).optional(),
});

export const adminDmWeeklyListQuerySchema = Joi.object({
  week_key: Joi.string().max(16).optional(),
  zone_id: Joi.alternatives().try(Joi.number().integer().positive(), Joi.string().valid('all')).optional(),
  search: Joi.string().max(200).optional(),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(15),
});