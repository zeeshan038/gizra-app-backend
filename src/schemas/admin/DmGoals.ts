import Joi from 'joi';
import {
  GOAL_GRANT_STATUS,
  GOAL_PERIOD_TYPES,
  GOAL_REWARD_TYPES,
} from '../../utils/deliveryman/goals/constants';

const date = Joi.string()
  .pattern(/^\d{4}-\d{2}-\d{2}$/)
  .custom((value, helpers) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value)
      ? value
      : helpers.error('any.invalid');
  });

const fields = {
  name: Joi.string().trim().min(1).max(191),
  description: Joi.string().trim().max(2000).allow('', null),
  period_type: Joi.string().valid(...GOAL_PERIOD_TYPES),
  target_deliveries: Joi.number().integer().min(1).max(100000),
  reward_type: Joi.string().valid(...GOAL_REWARD_TYPES),
  reward_amount_nis: Joi.number().positive().precision(2).max(1000000).allow(null),
  reward_title: Joi.string().trim().max(191).allow('', null),
  reward_description: Joi.string().trim().max(2000).allow('', null),
  all_zones: Joi.boolean(),
  zone_ids: Joi.array().items(Joi.number().integer().positive()).unique(),
  start_date: date,
  end_date: date,
  is_enabled: Joi.boolean(),
};

export const createDmGoalSchema = Joi.object({
  ...fields,
  name: fields.name.required(),
  period_type: fields.period_type.required(),
  target_deliveries: fields.target_deliveries.required(),
  reward_type: fields.reward_type.required(),
  all_zones: fields.all_zones.required(),
  start_date: date.required(),
  end_date: date.required(),
  is_enabled: fields.is_enabled.default(false),
});

export const updateDmGoalSchema = Joi.object(fields).min(1);

export const dmGoalSettingsSchema = Joi.object({ enabled: Joi.boolean().required() });

export const dmGoalListQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(15),
  period_type: fields.period_type,
  is_enabled: Joi.boolean(),
});

export const dmGoalRecordQuerySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(15),
  goal_id: Joi.number().integer().positive(),
  delivery_man_id: Joi.number().integer().positive(),
  status: Joi.string().valid(...Object.values(GOAL_GRANT_STATUS)),
  needs_review: Joi.boolean(),
  achieved: Joi.boolean(),
});

export const dmGoalRejectSchema = Joi.object({
  reason: Joi.string().trim().min(3).max(1000).required(),
});

export const dmGoalNoteSchema = Joi.object({
  note: Joi.string().trim().max(1000).allow('', null),
});

export const dmGoalReviewSchema = Joi.object({
  note: Joi.string().trim().min(3).max(1000).required(),
});
