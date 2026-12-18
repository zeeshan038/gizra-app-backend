import { Request, Response } from 'express';
import { requireDmIdFromRequest } from '../../utils/deliveryman/orderHelpers';
import { buildDriverWeeklyTargetPayload } from '../../utils/deliveryman/weeklyTarget/driverApi';
import { submitWeeklyTargetExplanation } from '../../utils/deliveryman/weeklyTarget/restrictions';
import { dmWeeklyExplanationSchema } from '../../schemas/deliveryman/WeeklyTarget';

export const getWeeklyTarget = async (req: Request, res: Response): Promise<any> => {
  const dmId = requireDmIdFromRequest(req);
  if (dmId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }
  try {
    const data = await buildDriverWeeklyTargetPayload(dmId);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const postWeeklyTargetExplanation = async (req: Request, res: Response): Promise<any> => {
  const dmId = requireDmIdFromRequest(req);
  if (dmId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }
  const validated = dmWeeklyExplanationSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }
  const result = await submitWeeklyTargetExplanation(dmId, validated.value.explanation);
  if (!result.ok) {
    return res.status(400).json({ status: false, msg: result.msg });
  }
  return res.status(200).json({
    status: true,
    msg: 'Explanation submitted. An admin will review your account.',
  });
};