import { Request, Response } from 'express';
import { restaurantTemporaryPauseSchema } from '../../schemas/vendor/RestaurantSetup';
import {
  applyRestaurantTemporaryPause,
  cancelRestaurantTemporaryPause,
  getRestaurantTemporaryPause,
  PAUSE_MESSAGE_PRESETS,
} from '../../utils/vendor/restaurantSetup/temporaryPause';
import { keyHasScope } from '../../utils/pos/auth/token';

function requirePartner(req: Request, res: Response) {
  if (!req.posPartner) {
    res.status(401).json({ status: false, msg: 'Unauthorized' });
    return null;
  }
  return req.posPartner;
}

function requireWrite(req: Request, res: Response): boolean {
  const key = req.posPartner?.key;
  if (!key || (!keyHasScope(key, 'orders:write') && !keyHasScope(key, '*'))) {
    res.status(403).json({ status: false, msg: 'POS token lacks orders:write scope' });
    return false;
  }
  return true;
}

/**
 * @Description Get timed pause / early-close status for the POS-mapped restaurant
 * @Route GET /api/v1/pos/restaurant/temporary-pause
 * @Access POS partner token
 */
export const posGetTemporaryPause = async (req: Request, res: Response): Promise<any> => {
  const partner = requirePartner(req, res);
  if (!partner) return;

  try {
    const data = await getRestaurantTemporaryPause(BigInt(partner.restaurantId));
    return res.status(200).json({
      status: true,
      msg: 'Temporary pause status fetched',
      data: {
        ...data,
        restaurant_id: partner.restaurantId,
        message_presets: PAUSE_MESSAGE_PRESETS,
      },
    });
  } catch (e: any) {
    const code = e.statusCode === 404 ? 404 : 500;
    return res.status(code).json({ status: false, msg: e.message || 'Failed to load pause status' });
  }
};

/**
 * @Description Apply timed pause / early close from third-party POS
 * @Route POST /api/v1/pos/restaurant/temporary-pause
 * @Access POS partner token
 */
export const posApplyTemporaryPause = async (req: Request, res: Response): Promise<any> => {
  const partner = requirePartner(req, res);
  if (!partner) return;
  if (!requireWrite(req, res)) return;

  const validated = restaurantTemporaryPauseSchema.validate(req.body || {}, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  try {
    const data = await applyRestaurantTemporaryPause(BigInt(partner.restaurantId), validated.value);
    return res.status(200).json({
      status: true,
      msg: 'Temporary pause applied',
      data: { ...data, restaurant_id: partner.restaurantId },
    });
  } catch (e: any) {
    const code = typeof e.statusCode === 'number' ? e.statusCode : 500;
    return res.status(code).json({ status: false, msg: e.message || 'Failed to apply pause' });
  }
};

/**
 * @Description Cancel timed pause / resume ordering from third-party POS
 * @Route DELETE /api/v1/pos/restaurant/temporary-pause
 * @Access POS partner token
 */
export const posCancelTemporaryPause = async (req: Request, res: Response): Promise<any> => {
  const partner = requirePartner(req, res);
  if (!partner) return;
  if (!requireWrite(req, res)) return;

  try {
    const data = await cancelRestaurantTemporaryPause(BigInt(partner.restaurantId));
    return res.status(200).json({
      status: true,
      msg: 'Temporary pause cancelled',
      data: { ...data, restaurant_id: partner.restaurantId },
    });
  } catch (e: any) {
    const code = e.statusCode === 404 ? 404 : 500;
    return res.status(code).json({ status: false, msg: e.message || 'Failed to cancel pause' });
  }
};
