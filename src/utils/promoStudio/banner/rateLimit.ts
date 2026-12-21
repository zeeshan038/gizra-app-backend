import prisma from '../../../config/database';
import { PromoStudioBannerError } from '../errors';
import { PROMO_BANNER_RATE_LIMIT_PER_HOUR } from './constants';

export async function assertBannerGenerationRateLimit(restaurantId: number): Promise<void> {
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const count = await prisma.promo_studio_banner_generations.count({
    where: {
      restaurant_id: BigInt(restaurantId),
      created_at: { gte: since },
      status: { in: ['success', 'started'] },
    },
  });
  if (count >= PROMO_BANNER_RATE_LIMIT_PER_HOUR) {
    throw new PromoStudioBannerError(
      'RATE_LIMITED',
      `Banner generation limit reached (${PROMO_BANNER_RATE_LIMIT_PER_HOUR} per hour)`
    );
  }
}

export async function recordBannerGenerationEvent(params: {
  restaurantId: number;
  campaignId: number;
  status: 'started' | 'success' | 'failed';
  model?: string | null;
}): Promise<void> {
  await prisma.promo_studio_banner_generations.create({
    data: {
      restaurant_id: BigInt(params.restaurantId),
      campaign_id: BigInt(params.campaignId),
      status: params.status,
      model: params.model ?? null,
      created_at: new Date(),
    },
  });
}