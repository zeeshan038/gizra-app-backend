import { Request, Response, NextFunction } from 'express';
import { getPromoStudioSettings } from './settings';

export async function requirePromoStudioEnabled(
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<any> {
  const settings = await getPromoStudioSettings();
  if (!settings.enabled) {
    return res.status(403).json({
      status: false,
      msg: 'Promo Studio is not enabled',
    });
  }
  return next();
}