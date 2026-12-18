import { Request, Response } from 'express';
import {
  acknowledgeDriverWeeklyHighlight,
  getDriverWeeklyHighlightsPayload,
} from '../../utils/deliveryman/weeklyHighlights/driverApi';

export const getWeeklyHighlights = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = Number((req as any).deliveryMan?.id);
  if (!deliveryManId) return res.status(401).json({ status: false, msg: 'Unauthorized' });
  try {
    const data = await getDriverWeeklyHighlightsPayload(deliveryManId);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

export const postWeeklyHighlightAck = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = Number((req as any).deliveryMan?.id);
  const publicId = String(req.params.id);
  if (!deliveryManId) return res.status(401).json({ status: false, msg: 'Unauthorized' });
  if (!publicId) return res.status(400).json({ status: false, msg: 'Invalid highlight id' });
  const result = await acknowledgeDriverWeeklyHighlight(deliveryManId, publicId);
  if (!result.ok) return res.status(400).json({ status: false, msg: result.msg });
  return res.status(200).json({ status: true, msg: 'Acknowledged' });
};