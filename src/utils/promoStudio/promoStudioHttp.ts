import { Response } from 'express';
import { PromoStudioBannerError, PromoStudioCampaignError } from './errors';

export function promoStudioCampaignHttpStatus(
  code: PromoStudioCampaignError['code']
): number {
  switch (code) {
    case 'NOT_FOUND':
      return 404;
    case 'FORBIDDEN':
    case 'FEATURE_DISABLED':
      return 403;
    case 'INVALID_INPUT':
    case 'INVALID_STATUS':
    case 'MAX_ACTIVE_REACHED':
      return 400;
    case 'CONFLICT':
      return 409;
    default:
      return 500;
  }
}

export function promoStudioBannerHttpStatus(code: PromoStudioBannerError['code']): number {
  switch (code) {
    case 'NOT_FOUND':
      return 404;
    case 'FORBIDDEN':
      return 403;
    case 'INVALID_INPUT':
    case 'INVALID_STATUS':
      return 400;
    case 'RATE_LIMITED':
      return 429;
    case 'TIMEOUT':
      return 504;
    case 'GENERATION_FAILED':
      return 502;
    case 'CONFLICT':
      return 409;
    default:
      return 500;
  }
}

export function sendPromoStudioBannerError(res: Response, err: unknown): Response {
  if (err instanceof PromoStudioBannerError) {
    return res.status(promoStudioBannerHttpStatus(err.code)).json({
      status: false,
      msg: err.message,
      code: err.code,
    });
  }
  return sendPromoStudioCampaignError(res, err);
}

export function sendPromoStudioCampaignError(res: Response, err: unknown): Response {
  if (err instanceof PromoStudioCampaignError) {
    return res.status(promoStudioCampaignHttpStatus(err.code)).json({
      status: false,
      msg: err.message,
      code: err.code,
    });
  }
  const msg = err instanceof Error ? err.message : 'Request failed';
  return res.status(500).json({ status: false, msg });
}