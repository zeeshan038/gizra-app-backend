import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { uploadToCloudflare } from '../../cloudflare';
import { normalizeStoredMedia, publicFoodMediaUrl } from '../../mediaStorage';
import { serializeCampaign, getOwnedDraftCampaign } from '../campaignService';
import { PromoStudioBannerError } from '../errors';
import {
  PROMO_BANNER_GENERATION_TIMEOUT_MS,
  PROMO_DISH_ALLOWED_MIME,
  PROMO_DISH_UPLOAD_MAX_BYTES,
  promoStudioBannerSubfolder,
  promoStudioDishSubfolder,
} from './constants';
import { generatePromoBannerBackground, isPromoBannerMockMode } from './geminiBackground';
import {
  assertRestaurantOwnsStoredMediaPath,
  fetchOwnedImageBuffer,
  getVendorCloudflareIdForRestaurant,
  normalizePromoMediaRef,
  rejectExternalImageUrl,
  sponsoredLabelForHeadline,
} from './mediaAccess';
import { assertBannerGenerationRateLimit, recordBannerGenerationEvent } from './rateLimit';
import { composeMockBannerBackground, compositePromoBannerWithText } from './textOverlay';

const bannerGenerationChains = new Map<number, Promise<void>>();

/** Serialize Gemini/R2 work per campaign in-process (pool-safe). */
async function withCampaignBannerConcurrency<T>(
  campaignId: number,
  fn: () => Promise<T>
): Promise<T> {
  const tail = bannerGenerationChains.get(campaignId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chain = tail.then(() => gate);
  bannerGenerationChains.set(campaignId, chain);
  await tail;
  try {
    return await fn();
  } finally {
    release();
    if (bannerGenerationChains.get(campaignId) === chain) {
      bannerGenerationChains.delete(campaignId);
    }
  }
}

function validateDishUpload(file: { mimetype: string; size: number }): void {
  if (!PROMO_DISH_ALLOWED_MIME.has(file.mimetype)) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Dish image must be JPEG, PNG, or WebP');
  }
  if (file.size > PROMO_DISH_UPLOAD_MAX_BYTES) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Dish image exceeds 5 MB limit');
  }
}

export async function listRestaurantDishPhotos(restaurantId: number) {
  const rows = await prisma.food.findMany({
    where: {
      restaurant_id: new Prisma.Decimal(restaurantId),
      status: true,
      image: { not: null },
    },
    select: { id: true, name: true, image: true },
    orderBy: [{ order_count: 'desc' }, { id: 'desc' }],
    take: 250,
  });

  return rows
    .filter((r) => r.image && String(r.image).trim().length > 0)
    .map((r) => ({
      food_id: Number(r.id),
      name: r.name,
      image: normalizePromoMediaRef(String(r.image)),
      image_full_url: publicFoodMediaUrl(String(r.image)),
    }));
}

export async function setDraftCampaignDishFromFood(params: {
  restaurantId: number;
  campaignId: number;
  foodId: number;
}) {
  await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  const food = await prisma.food.findFirst({
    where: {
      id: BigInt(params.foodId),
      restaurant_id: new Prisma.Decimal(params.restaurantId),
      status: true,
    },
    select: { id: true, image: true },
  });
  if (!food?.image?.trim()) {
    throw new PromoStudioBannerError('NOT_FOUND', 'Menu item not found or has no image');
  }
  const dishPath = normalizePromoMediaRef(food.image);
  const { cloudflareId } = await getVendorCloudflareIdForRestaurant(params.restaurantId);
  assertRestaurantOwnsStoredMediaPath(params.restaurantId, cloudflareId, dishPath);

  const row = await prisma.promo_studio_campaigns.update({
    where: { id: BigInt(params.campaignId) },
    data: {
      dish_image: dishPath,
      menu_food_id: food.id,
      dish_image_source: 'menu_food',
      updated_at: new Date(),
    },
  });
  return serializeCampaign(row);
}

export async function setDraftCampaignDishUpload(params: {
  restaurantId: number;
  campaignId: number;
  buffer: Buffer;
  mimetype: string;
  originalName: string;
}) {
  await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  validateDishUpload({ mimetype: params.mimetype, size: params.buffer.length });

  const subfolder = promoStudioDishSubfolder(params.restaurantId, params.campaignId);
  const hosted = await uploadToCloudflare(
    params.buffer,
    params.mimetype,
    params.originalName || 'dish.jpg',
    subfolder
  );
  const dishPath = normalizeStoredMedia(hosted, '');
  if (!dishPath) {
    throw new PromoStudioBannerError('GENERATION_FAILED', 'Failed to store dish image');
  }

  const row = await prisma.promo_studio_campaigns.update({
    where: { id: BigInt(params.campaignId) },
    data: {
      dish_image: dishPath,
      menu_food_id: null,
      dish_image_source: 'upload',
      updated_at: new Date(),
    },
  });
  return serializeCampaign(row);
}

export async function updateDraftCampaignHeadline(params: {
  restaurantId: number;
  campaignId: number;
  headline: string;
}) {
  const headline = params.headline?.trim();
  if (!headline || headline.length > 35) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Headline is required (max 35 characters)');
  }
  await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  const row = await prisma.promo_studio_campaigns.update({
    where: { id: BigInt(params.campaignId) },
    data: { headline, updated_at: new Date() },
  });
  return serializeCampaign(row);
}

export async function getDraftBannerPreview(restaurantId: number, campaignId: number) {
  const row = await getOwnedDraftCampaign(restaurantId, campaignId);
  const campaign = serializeCampaign(row);
  return {
    campaign,
    preview: {
      aspect_ratio: '2:1',
      sponsored_label: sponsoredLabelForHeadline(campaign.headline),
      can_generate: Boolean(campaign.dish_image?.trim() && campaign.headline?.trim()),
      has_banner: Boolean(campaign.banner_image?.trim()),
      banner_generation_model: campaign.banner_generation_model,
      banner_generated_at: campaign.banner_generated_at,
    },
  };
}

async function runWithGenerationTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new PromoStudioBannerError('TIMEOUT', 'Banner generation timed out'));
    }, PROMO_BANNER_GENERATION_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function generateDraftCampaignBanner(params: {
  restaurantId: number;
  campaignId: number;
  regenerate?: boolean;
}) {
  const campaignRow = await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  if (!campaignRow.dish_image?.trim()) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Set a dish photo before generating a banner');
  }
  if (!campaignRow.headline?.trim()) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Headline is required');
  }
  if (!params.regenerate && campaignRow.banner_image?.trim()) {
    throw new PromoStudioBannerError(
      'CONFLICT',
      'Banner already exists; use regenerate to replace it'
    );
  }

  return withCampaignBannerConcurrency(params.campaignId, async () => {
    await assertBannerGenerationRateLimit(params.restaurantId);
    await recordBannerGenerationEvent({
      restaurantId: params.restaurantId,
      campaignId: params.campaignId,
      status: 'started',
    });

    try {
      const result = await runWithGenerationTimeout(
        buildAndStoreBanner(params.restaurantId, params.campaignId, campaignRow)
      );
      await recordBannerGenerationEvent({
        restaurantId: params.restaurantId,
        campaignId: params.campaignId,
        status: 'success',
        model: result.generation.model,
      });
      return result;
    } catch (e) {
      await recordBannerGenerationEvent({
        restaurantId: params.restaurantId,
        campaignId: params.campaignId,
        status: 'failed',
      });
      throw e;
    }
  });
}

async function buildAndStoreBanner(
  restaurantId: number,
  campaignId: number,
  campaignRow: Awaited<ReturnType<typeof getOwnedDraftCampaign>>
) {
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { name: true, logo: true },
  });
  if (!restaurant) {
    throw new PromoStudioBannerError('NOT_FOUND', 'Restaurant not found');
  }

  const { cloudflareId } = await getVendorCloudflareIdForRestaurant(restaurantId);
  const dishPath = campaignRow.dish_image!;
  rejectExternalImageUrl(dishPath);
  const dishImage = await fetchOwnedImageBuffer(restaurantId, cloudflareId, dishPath);

  let logoBuffer: Buffer | null = null;
  if (restaurant.logo?.trim()) {
    try {
      const logo = await fetchOwnedImageBuffer(restaurantId, cloudflareId, restaurant.logo);
      logoBuffer = logo.buffer;
    } catch {
      logoBuffer = null;
    }
  }

  let backgroundBuffer: Buffer;
  let modelUsed: string;

  if (isPromoBannerMockMode()) {
    backgroundBuffer = await composeMockBannerBackground(dishImage.buffer);
    modelUsed = 'mock-compositor';
  } else {
    const bg = await generatePromoBannerBackground({
      dishImage,
      restaurantName: restaurant.name,
      logo: logoBuffer
        ? { buffer: logoBuffer, mimeType: dishImage.mimeType }
        : null,
    });
    backgroundBuffer = bg.buffer;
    modelUsed = bg.model;
  }

  const finalJpeg = await compositePromoBannerWithText(
    backgroundBuffer,
    { headline: campaignRow.headline, restaurantName: restaurant.name },
    logoBuffer
  );

  const subfolder = promoStudioBannerSubfolder(restaurantId, campaignId);
  const hosted = await uploadToCloudflare(
    finalJpeg,
    'image/jpeg',
    `promo-banner-${campaignId}.jpg`,
    subfolder
  );
  const bannerPath = normalizeStoredMedia(hosted, '');
  if (!bannerPath) {
    throw new PromoStudioBannerError('GENERATION_FAILED', 'Failed to store generated banner');
  }

  const now = new Date();
  const lockKey = `promo_studio:banner:${campaignId}`;
  const updated = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    return tx.promo_studio_campaigns.update({
      where: { id: BigInt(campaignId) },
      data: {
        banner_image: bannerPath,
        banner_generation_model: modelUsed,
        banner_generated_at: now,
        updated_at: now,
      },
    });
  });

  return {
    campaign: serializeCampaign(updated),
    generation: {
      model: modelUsed,
      aspect_ratio: '2:1',
      stored_path: bannerPath,
    },
  };
}