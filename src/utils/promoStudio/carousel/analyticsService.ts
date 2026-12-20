import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { isPromoStudioCampaignLive } from '../campaignLifecycle';
import { verifyCarouselSessionToken } from './carouselSession';

export type CarouselAnalyticsEventInput = {
  event_type: 'impression' | 'click';
  campaign_id: number;
  carousel_session_token: string;
  client_session?: string | null;
  client_event_id: string;
  visible?: boolean;
  zone_ids: number[];
  user_id?: number | null;
  guest_id?: number | null;
};

export type CarouselAnalyticsResult = {
  recorded: boolean;
  duplicate: boolean;
  reason?: string;
};

const MAX_EVENTS_PER_SESSION_PER_MINUTE = 120;

function carouselAnalyticsEventKey(params: {
  carouselSessionId: string;
  campaignId: number;
  eventType: string;
  clientEventId: string;
}): string {
  return `promo_studio:carousel:${params.carouselSessionId}:${params.eventType}:${params.campaignId}:${params.clientEventId}`;
}

async function assertSessionRateLimit(carouselSessionId: string): Promise<boolean> {
  const since = new Date(Date.now() - 60_000);
  const count = await prisma.promo_studio_carousel_analytics_events.count({
    where: {
      carousel_session_id: carouselSessionId,
      created_at: { gte: since },
    },
  });
  return count < MAX_EVENTS_PER_SESSION_PER_MINUTE;
}

export async function recordCarouselAnalyticsEvent(
  input: CarouselAnalyticsEventInput
): Promise<CarouselAnalyticsResult> {
  if (input.event_type === 'impression' && input.visible !== true) {
    return { recorded: false, duplicate: false, reason: 'impressions_require_visible_true' };
  }

  const session = verifyCarouselSessionToken(input.carousel_session_token, input.zone_ids);
  if (!session) {
    return { recorded: false, duplicate: false, reason: 'invalid_carousel_session' };
  }

  if (!session.campaign_ids.includes(input.campaign_id)) {
    return { recorded: false, duplicate: false, reason: 'campaign_not_in_session' };
  }

  if (!(await assertSessionRateLimit(session.sid))) {
    return { recorded: false, duplicate: false, reason: 'rate_limited' };
  }

  const campaign = await prisma.promo_studio_campaigns.findUnique({
    where: { id: BigInt(input.campaign_id) },
    select: {
      id: true,
      status: true,
      expires_at: true,
      approved_at: true,
      banner_image: true,
    },
  });

  if (
    !campaign ||
    !campaign.approved_at ||
    !campaign.banner_image?.trim() ||
    !isPromoStudioCampaignLive({
      status: campaign.status,
      expires_at: campaign.expires_at,
    })
  ) {
    return { recorded: false, duplicate: false, reason: 'campaign_not_live' };
  }

  const zoneId = input.zone_ids[0] ?? null;
  const eventKey = carouselAnalyticsEventKey({
    carouselSessionId: session.sid,
    campaignId: input.campaign_id,
    eventType: input.event_type,
    clientEventId: input.client_event_id,
  });

  try {
    await prisma.$transaction(async (tx) => {
      await tx.promo_studio_carousel_analytics_events.create({
        data: {
          campaign_id: BigInt(input.campaign_id),
          event_type: input.event_type,
          event_key: eventKey,
          carousel_session_id: session.sid,
          client_session: input.client_session?.trim() || null,
          client_event_id: input.client_event_id,
          user_id: input.user_id != null ? BigInt(input.user_id) : null,
          guest_id: input.guest_id != null ? BigInt(input.guest_id) : null,
          zone_id: zoneId,
          created_at: new Date(),
        },
      });

      if (input.event_type === 'impression') {
        await tx.promo_studio_campaigns.update({
          where: { id: BigInt(input.campaign_id) },
          data: { impressions_count: { increment: 1 } },
        });
      } else {
        await tx.promo_studio_campaigns.update({
          where: { id: BigInt(input.campaign_id) },
          data: { clicks_count: { increment: 1 } },
        });
      }
    });
    return { recorded: true, duplicate: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return { recorded: false, duplicate: true, reason: 'duplicate_event' };
    }
    throw e;
  }
}