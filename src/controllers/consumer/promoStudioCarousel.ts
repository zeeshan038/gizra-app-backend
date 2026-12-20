import { Request, Response } from 'express';
import { sendApiError, errorMessageFromUnknown } from '../../utils/apiErrorResponse';
import { parseCoordinatesFromRequest, parseZoneIdsFromRequest } from '../../utils/consumer/favouriteHelpers';
import { requireZoneIds } from '../../utils/consumer/zoneHeaders';
import { resolveCartSessionFromRequest } from '../../utils/consumer/cartSession';
import { buildConsumerPromoStudioCarousel } from '../../utils/promoStudio/carousel/carouselService';
import { recordCarouselAnalyticsEvent } from '../../utils/promoStudio/carousel/analyticsService';
import {
  consumerPromoStudioCarouselAnalyticsSchema,
  ConsumerPromoStudioCarouselAnalyticsBody,
} from '../../schemas/consumer/PromoStudioCarousel';

/**
 * @Description Sponsored Promo Studio carousel for customer home (separate from legacy banners/ads).
 * @Route GET /api/consumer/promo-studio/carousel
 * @Access Public (zone_id required; optional latitude/longitude headers for delivery eligibility)
 */
export const getConsumerPromoStudioCarousel = async (
  req: Request,
  res: Response
): Promise<any> => {
  const zoneIds = requireZoneIds(req, res);
  if (!zoneIds) return;

  const coords = parseCoordinatesFromRequest(req);
  try {
    const data = await buildConsumerPromoStudioCarousel({ zoneIds, coords });
    return res.status(200).json({
      status: true,
      msg: 'Sponsored carousel',
      data,
    });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};

/**
 * @Description Record carousel impression (visible only) or click. Not counted on carousel fetch.
 * @Route POST /api/consumer/promo-studio/carousel/analytics
 * @Access Public with guest_id or Bearer customer/guest JWT
 */
export const postConsumerPromoStudioCarouselAnalytics = async (
  req: Request,
  res: Response
): Promise<any> => {
  const validated = consumerPromoStudioCarouselAnalyticsSchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }

  const body = validated.value as ConsumerPromoStudioCarouselAnalyticsBody;
  const zoneFromBody = body.zone_id;
  const zoneIds =
    parseZoneIdsFromRequest(req) ??
    (Array.isArray(zoneFromBody)
      ? zoneFromBody
      : zoneFromBody != null
        ? [zoneFromBody]
        : null);

  if (!zoneIds?.length) {
    return res.status(403).json({
      status: false,
      msg: 'Zone id is required (query zone_id or body zone_id).',
    });
  }

  const session = resolveCartSessionFromRequest(req, {
    is_guest: body.is_guest,
    guest_id: body.guest_id ?? undefined,
  });
  if ('error' in session && !body.is_guest && body.guest_id == null) {
    return res.status(session.error.status).json({ status: false, msg: session.error.msg });
  }

  const identity =
    'error' in session
      ? { user_id: null, guest_id: body.guest_id ?? null }
      : session.is_guest
        ? { user_id: null, guest_id: session.user_id }
        : { user_id: session.user_id, guest_id: null };

  if (body.is_guest && !identity.guest_id) {
    return res.status(400).json({ status: false, msg: 'guest_id is required for guest users' });
  }

  try {
    const result = await recordCarouselAnalyticsEvent({
      event_type: body.event_type,
      campaign_id: body.campaign_id,
      carousel_session_token: body.carousel_session_token,
      client_session: body.client_session,
      client_event_id: body.client_event_id,
      visible: body.visible,
      zone_ids: zoneIds,
      user_id: identity.user_id,
      guest_id: identity.guest_id,
    });

    return res.status(200).json({
      status: true,
      msg: result.recorded ? 'Event recorded' : 'Event ignored',
      data: result,
    });
  } catch (e: unknown) {
    return sendApiError(res, 500, errorMessageFromUnknown(e));
  }
};