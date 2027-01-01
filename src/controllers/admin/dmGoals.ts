import { Request, Response } from 'express';
import type Joi from 'joi';
import {
  createDmGoalSchema,
  dmGoalListQuerySchema,
  dmGoalNoteSchema,
  dmGoalRecordQuerySchema,
  dmGoalRejectSchema,
  dmGoalReviewSchema,
  dmGoalSettingsSchema,
  updateDmGoalSchema,
} from '../../schemas/admin/DmGoals';
import { getGoalsConfig, setGoalsEnabled, GoalsConfig } from '../../utils/deliveryman/goals/config';
import {
  createGoal,
  deleteGoal,
  getGoal,
  GoalError,
  listGoalGrants,
  listGoalProgress,
  listGoals,
  updateGoal,
} from '../../utils/admin/deliverymen/goalsAdmin';
import {
  approveGoalGrant,
  fulfillGoalGrant,
  payGoalGrant,
  rejectGoalGrant,
  reviewGoalGrant,
} from '../../utils/admin/deliverymen/goalRewards';

function validate(schema: Joi.ObjectSchema, input: unknown): any {
  const { error, value } = schema.validate(input, { stripUnknown: true });
  if (error) throw new GoalError(error.details[0]?.message ?? 'Invalid request');
  return value;
}

function goalId(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new GoalError('Invalid goal id');
  return id;
}

function grantId(req: Request): number {
  const id = Number(req.params.grantId);
  if (!Number.isInteger(id) || id <= 0) throw new GoalError('Invalid reward id');
  return id;
}

function settings(config: GoalsConfig) {
  return { enabled: config.enabled, activated_at: config.activatedAt?.toISOString() ?? null };
}

function handle(run: (req: Request) => Promise<unknown>, successStatus = 200) {
  return async (req: Request, res: Response): Promise<any> => {
    try {
      const data = await run(req);
      return res.status(successStatus).json({ status: true, msg: 'Success', data });
    } catch (e) {
      if (e instanceof GoalError) {
        return res.status(e.statusCode).json({ status: false, msg: e.message });
      }
      console.error('[admin] driver goals request failed', e);
      return res.status(500).json({ status: false, msg: 'Request failed' });
    }
  };
}

export const getDmGoalSettings = handle(async () => settings(await getGoalsConfig()));

export const patchDmGoalSettings = handle(async (req) =>
  settings(await setGoalsEnabled(validate(dmGoalSettingsSchema, req.body).enabled))
);

export const listDmGoals = handle(async (req) =>
  listGoals(validate(dmGoalListQuerySchema, req.query))
);

export const getDmGoal = handle(async (req) => getGoal(goalId(req)));

export const createDmGoal = handle(
  async (req) => createGoal(validate(createDmGoalSchema, req.body), Number(req.user?.id)),
  201
);

export const updateDmGoal = handle(async (req) =>
  updateGoal(goalId(req), validate(updateDmGoalSchema, req.body), Number(req.user?.id))
);

export const deleteDmGoal = handle(async (req) => {
  await deleteGoal(goalId(req));
  return null;
});

export const listDmGoalProgress = handle(async (req) =>
  listGoalProgress(validate(dmGoalRecordQuerySchema, req.query))
);

export const listDmGoalGrants = handle(async (req) =>
  listGoalGrants(validate(dmGoalRecordQuerySchema, req.query))
);

export const approveDmGoalGrant = handle(async (req) =>
  approveGoalGrant(grantId(req), Number(req.user?.id))
);

export const payDmGoalGrant = handle(async (req) =>
  payGoalGrant(grantId(req), Number(req.user?.id))
);

export const fulfillDmGoalGrant = handle(async (req) =>
  fulfillGoalGrant(
    grantId(req),
    Number(req.user?.id),
    validate(dmGoalNoteSchema, req.body ?? {}).note
  )
);

export const rejectDmGoalGrant = handle(async (req) =>
  rejectGoalGrant(grantId(req), Number(req.user?.id), validate(dmGoalRejectSchema, req.body).reason)
);

export const reviewDmGoalGrant = handle(async (req) =>
  reviewGoalGrant(grantId(req), Number(req.user?.id), validate(dmGoalReviewSchema, req.body).note)
);
