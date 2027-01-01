import { Request, Response } from 'express';
import { buildDriverGoalsPayload, listDriverGoalRewards } from '../../utils/deliveryman/goals/driverApi';
import { requireDmIdFromRequest } from '../../utils/deliveryman/orderHelpers';

function handle(run: (deliveryManId: number, req: Request) => Promise<unknown>) {
  return async (req: Request, res: Response): Promise<any> => {
    const deliveryManId = requireDmIdFromRequest(req);
    if (deliveryManId == null) {
      return res.status(401).json({ status: false, msg: 'Unauthorized' });
    }
    try {
      const data = await run(deliveryManId, req);
      return res.status(200).json({ status: true, msg: 'Success', data });
    } catch (e) {
      console.error('[driver-goals] request failed', e);
      return res.status(500).json({ status: false, msg: 'Failed to load goals' });
    }
  };
}

export const getDriverGoals = handle((deliveryManId) => buildDriverGoalsPayload(deliveryManId));

export const getDriverGoalRewards = handle((deliveryManId, req) => {
  const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const limit = Math.min(50, Math.max(1, Math.floor(Number(req.query.limit)) || 15));
  return listDriverGoalRewards(deliveryManId, page, limit);
});
