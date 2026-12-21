import { Request, Response } from 'express';
import { buildDriverMonthlyLeaderboardPayload } from '../../utils/deliveryman/monthlyLeaderboard/driverApi';
import { requireDmIdFromRequest } from '../../utils/deliveryman/orderHelpers';

export const getMonthlyLeaderboard = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = requireDmIdFromRequest(req);
  if (deliveryManId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }
  const monthKey = typeof req.query.month_key === 'string' ? req.query.month_key : undefined;
  try {
    const data = await buildDriverMonthlyLeaderboardPayload(deliveryManId, monthKey);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed to load leaderboard';
    return res.status(500).json({ status: false, msg });
  }
};