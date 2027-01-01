import { isCampaignDiscountAllowed } from '../../pricing/promoDiscount';
import { Prisma, promo_studio_campaigns } from '@prisma/client';
import sharp from 'sharp';
import prisma from '../../../config/database';
import { uploadToCloudflare } from '../../cloudflare';
import {
  normalizeStoredMedia,
  publicFoodMediaUrl,
  publicRestaurantMediaUrl,
} from '../../mediaStorage';
import {
  DraftTextPatch,
  advisoryLockCampaign,
  describeCampaign,
  getOwnedDraftCampaign,
  loadCampaignProducts,
} from '../campaignService';
import { resolveBannerLanguage } from '../bannerLanguage';
import { PROMO_STUDIO_TX_OPTIONS } from '../constants';
import {
  PROMO_PRODUCT_SELECT,
  campaignDiscountClaim,
  campaignProductProblem,
  campaignDiscountConfigProblem,
  currentProductDiscount,
  discountClaimProblem,
  isPromoProductAvailable,
} from '../productDiscount';
import { PromoStudioBannerError } from '../errors';
import {
  PROMO_BANNER_GENERATION_TIMEOUT_MS,
  PROMO_BANNER_UPLOAD_MAX_BYTES,
  PROMO_BANNER_UPLOAD_MIN_HEIGHT,
  PROMO_BANNER_UPLOAD_MIN_WIDTH,
  PROMO_DISH_ALLOWED_MIME,
  PROMO_DISH_UPLOAD_MAX_BYTES,
  promoStudioBannerSubfolder,
  promoStudioDishSubfolder,
} from './constants';
import { generatePromoBannerBackground, isPromoBannerMockMode } from './geminiBackground';
import {
  assertRestaurantOwnsStoredMediaPath,
  fetchImageBufferWithLimits,
  fetchOwnedImageBuffer,
  getVendorCloudflareIdForRestaurant,
  normalizePromoMediaRef,
  rejectExternalImageUrl,
  sponsoredLabelForHeadline,
} from './mediaAccess';
import { assertBannerGenerationRateLimit, recordBannerGenerationEvent } from './rateLimit';
import {
  composeMockBannerBackground,
  composePromoBanner,
  composeUploadedBanner,
} from './textOverlay';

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

/** Runs a draft write under the lock submit uses, so nothing can change after submission. */
async function updateDraftLocked(
  restaurantId: number,
  campaignId: number,
  build: (
    fresh: promo_studio_campaigns
  ) => Prisma.promo_studio_campaignsUpdateInput | null
): Promise<promo_studio_campaigns | null> {
  return prisma.$transaction(async (tx) => {
    await advisoryLockCampaign(tx, campaignId);
    const fresh = await getOwnedDraftCampaign(restaurantId, campaignId, tx);
    const data = build(fresh);
    if (!data) return null;
    return tx.promo_studio_campaigns.update({
      where: { id: fresh.id },
      data: { ...data, updated_at: new Date() },
    });
  }, PROMO_STUDIO_TX_OPTIONS);
}

/** An AI banner shows the previous product/photo, so it cannot outlive a change of either. */
function clearAiBanner(row: promo_studio_campaigns): Prisma.promo_studio_campaignsUpdateInput {
  if (row.banner_source === 'upload') return {};
  return {
    banner_image: null,
    banner_background_image: null,
    banner_generation_model: null,
    banner_generated_at: null,
  };
}

export async function listRestaurantDishPhotos(restaurantId: number) {
  const rows = await prisma.food.findMany({
    where: { restaurant_id: new Prisma.Decimal(restaurantId), status: true, is_draft: 0 },
    select: PROMO_PRODUCT_SELECT,
    orderBy: [{ order_count: 'desc' }, { id: 'desc' }],
    take: 2000,
  });

  return rows.map((r) => {
    const image = r.image?.trim() ? normalizePromoMediaRef(r.image) : null;
    return {
      food_id: Number(r.id),
      product_id: Number(r.id),
      name: r.name,
      image,
      image_full_url: image ? publicFoodMediaUrl(image) : null,
      price: Number(r.price),
      discount: currentProductDiscount(r),
    };
  });
}

/** Selects the promoted product. Its menu photo becomes the banner photo when it has a usable one. */
export async function setDraftCampaignDishFromFood(params: {
  restaurantId: number;
  campaignId: number;
  foodId: number;
}) {
  await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  const food = await prisma.food.findUnique({
    where: { id: BigInt(params.foodId) },
    select: PROMO_PRODUCT_SELECT,
  });
  if (!isPromoProductAvailable(food, params.restaurantId)) {
    throw new PromoStudioBannerError('NOT_FOUND', 'Menu product not found or not available');
  }

  let dishPath: string | null = null;
  if (food.image?.trim()) {
    const candidate = normalizePromoMediaRef(food.image);
    const { cloudflareId } = await getVendorCloudflareIdForRestaurant(params.restaurantId);
    try {
      assertRestaurantOwnsStoredMediaPath(params.restaurantId, cloudflareId, candidate);
      dishPath = candidate;
    } catch {
      dishPath = null; // still selectable: the vendor can upload a photo or a finished banner
    }
  }

  const row = await updateDraftLocked(params.restaurantId, params.campaignId, (fresh) => {
    const unchanged = fresh.menu_food_id === food.id && fresh.dish_image === dishPath;
    return {
      dish_image: dishPath,
      menu_food_id: food.id,
      dish_image_source: 'menu_food',
      ...(unchanged ? {} : clearAiBanner(fresh)),
    };
  });
  return describeCampaign(row!);
}

/** Custom photo of the selected product; the product link is kept. */
export async function setDraftCampaignDishUpload(params: {
  restaurantId: number;
  campaignId: number;
  buffer: Buffer;
  mimetype: string;
  originalName: string;
}) {
  await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  validateDishUpload({ mimetype: params.mimetype, size: params.buffer.length });

  const dishPath = await storePromoImage(
    params.buffer,
    params.mimetype,
    params.originalName || 'dish.jpg',
    promoStudioDishSubfolder(params.restaurantId, params.campaignId)
  );

  const row = await updateDraftLocked(params.restaurantId, params.campaignId, (fresh) => ({
    dish_image: dishPath,
    dish_image_source: 'upload',
    ...clearAiBanner(fresh),
  }));
  return describeCampaign(row!);
}

async function storePromoImage(
  buffer: Buffer,
  mimetype: string,
  name: string,
  subfolder: string
): Promise<string> {
  const stored = normalizeStoredMedia(await uploadToCloudflare(buffer, mimetype, name, subfolder), '');
  if (!stored) throw new PromoStudioBannerError('GENERATION_FAILED', 'Failed to store image');
  return stored;
}

/** Finished artwork supplied by the restaurant. Needs no dish photo and no AI call. */
export async function setDraftCampaignBannerUpload(params: {
  restaurantId: number;
  campaignId: number;
  buffer: Buffer;
  mentionsDiscount: boolean;
}) {
  const campaign = await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  if (params.buffer.length > PROMO_BANNER_UPLOAD_MAX_BYTES) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Banner image exceeds 8 MB limit');
  }

  let banner: Buffer;
  try {
    // Trust the decoded file, not the client-supplied mime type.
    const meta = await sharp(params.buffer).metadata();
    if (!['jpeg', 'png', 'webp'].includes(meta.format ?? '')) {
      throw new PromoStudioBannerError('INVALID_INPUT', 'Banner must be JPEG, PNG, or WebP');
    }
    if (
      (meta.width ?? 0) < PROMO_BANNER_UPLOAD_MIN_WIDTH ||
      (meta.height ?? 0) < PROMO_BANNER_UPLOAD_MIN_HEIGHT
    ) {
      throw new PromoStudioBannerError(
        'INVALID_INPUT',
        `Banner must be at least ${PROMO_BANNER_UPLOAD_MIN_WIDTH}x${PROMO_BANNER_UPLOAD_MIN_HEIGHT} pixels (recommended 1200x600)`
      );
    }
    banner = await composeUploadedBanner(
      params.buffer,
      resolveBannerLanguage(campaign.language, campaign.headline)
    );
  } catch (e) {
    if (e instanceof PromoStudioBannerError) throw e;
    throw new PromoStudioBannerError('INVALID_INPUT', 'Banner image could not be read');
  }

  const bannerPath = await storePromoImage(
    banner,
    'image/jpeg',
    `promo-banner-${params.campaignId}.jpg`,
    promoStudioBannerSubfolder(params.restaurantId, params.campaignId)
  );
  const row = await updateDraftLocked(params.restaurantId, params.campaignId, () => ({
    banner_image: bannerPath,
    banner_source: 'upload',
    banner_background_image: null,
    banner_generation_model: null,
    banner_generated_at: null,
    banner_mentions_discount: params.mentionsDiscount,
  }));
  return describeCampaign(row!);
}

function bannerTextKey(row: promo_studio_campaigns): string {
  return JSON.stringify([
    row.headline,
    row.supporting_text ?? null,
    row.footer_text ?? null,
    row.language ?? null,
  ]);
}

/** Draws the stored text over an existing background and the real product photo. */
async function renderCampaignBanner(
  campaign: promo_studio_campaigns,
  assets: BannerAssets
): Promise<string> {
  const jpeg = await composePromoBanner({
    background: assets.background,
    productPhoto: assets.dish.buffer,
    logo: assets.logo,
    text: {
      language: resolveBannerLanguage(campaign.language, campaign.headline),
      headline: campaign.headline,
      supportingText: campaign.supporting_text,
      footerText: campaign.footer_text,
      restaurantName: assets.restaurantName,
    },
  });
  return storePromoImage(
    jpeg,
    'image/jpeg',
    `promo-banner-${campaign.id}.jpg`,
    promoStudioBannerSubfolder(Number(campaign.restaurant_id), Number(campaign.id))
  );
}

type BannerAssets = {
  background: Buffer;
  dish: { buffer: Buffer; mimeType: string };
  logo: Buffer | null;
  restaurantName: string;
};

async function loadBannerAssets(
  campaign: promo_studio_campaigns
): Promise<Omit<BannerAssets, 'background'> & { cloudflareId: string | null }> {
  const restaurantId = Number(campaign.restaurant_id);
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: campaign.restaurant_id },
    select: { name: true, logo: true },
  });
  if (!restaurant) throw new PromoStudioBannerError('NOT_FOUND', 'Restaurant not found');
  const { cloudflareId } = await getVendorCloudflareIdForRestaurant(restaurantId);
  const dishPath = campaign.dish_image!;
  rejectExternalImageUrl(dishPath);
  const dish = await fetchOwnedImageBuffer(restaurantId, cloudflareId, dishPath);
  let logo: Buffer | null = null;
  const logoRef = restaurant.logo?.trim();
  if (logoRef) {
    try {
      // Bare filenames live in the restaurant folder, not the product folder used for food.
      const legacyUrl = logoRef.includes('/') ? null : publicRestaurantMediaUrl(logoRef, 'logo');
      logo = (
        legacyUrl
          ? await fetchImageBufferWithLimits(legacyUrl)
          : await fetchOwnedImageBuffer(restaurantId, cloudflareId, logoRef)
      ).buffer;
    } catch {
      logo = null;
    }
  }
  return { dish, logo, restaurantName: restaurant.name, cloudflareId };
}

/** Keeps the three discount columns consistent and rejects a discount that could not apply. */
async function normalizeDiscountPatch(
  current: promo_studio_campaigns,
  patch: DraftTextPatch
): Promise<DraftTextPatch> {
  const keys = ['promo_discount_type', 'promo_discount_value', 'promo_scope'] as const;
  if (keys.every((key) => patch[key] === undefined)) return patch;

  const type =
    patch.promo_discount_type !== undefined
      ? patch.promo_discount_type
      : current.promo_discount_type;
  if (!type) {
    return { ...patch, promo_discount_type: null, promo_discount_value: null, promo_scope: null };
  }
  const value = patch.promo_discount_value ?? Number(current.promo_discount_value ?? 0);
  const scope = patch.promo_scope ?? current.promo_scope ?? 'product';
  const merged = {
    ...current,
    promo_discount_type: type,
    promo_discount_value: new Prisma.Decimal(value),
    promo_scope: scope,
  };
  const product =
    (await loadCampaignProducts([merged])).get(String(merged.menu_food_id)) ?? null;
  const problem = campaignDiscountConfigProblem(
    merged,
    product,
    await isCampaignDiscountAllowed(Number(current.restaurant_id))
  );
  if (problem) throw new PromoStudioBannerError('INVALID_INPUT', problem);
  return {
    ...patch,
    promo_discount_type: type as 'percent' | 'amount',
    promo_discount_value: value,
    promo_scope: scope as 'product' | 'restaurant',
  };
}

/**
 * Saves text/duration edits. If an AI banner exists its text is redrawn first and both are saved
 * together, so the stored text and the image can never disagree. No AI call is made.
 */
export async function updateDraftCampaignText(params: {
  restaurantId: number;
  campaignId: number;
  patch: DraftTextPatch;
}) {
  const current = await getOwnedDraftCampaign(params.restaurantId, params.campaignId);
  const patch = await normalizeDiscountPatch(current, params.patch);
  const next = { ...current, ...patch } as promo_studio_campaigns;
  const textChanged = bannerTextKey(next) !== bannerTextKey(current);
  const languageChanged = (next.language ?? null) !== (current.language ?? null);

  let bannerPath: string | null | undefined;
  if (textChanged && current.banner_image && current.banner_source !== 'upload') {
    if (current.banner_background_image && current.dish_image) {
      const { cloudflareId, ...assets } = await loadBannerAssets(current);
      const background = await fetchOwnedImageBuffer(
        params.restaurantId,
        cloudflareId,
        current.banner_background_image
      );
      bannerPath = await renderCampaignBanner(next, { ...assets, background: background.buffer });
    } else {
      bannerPath = null; // legacy draft without a reusable background: must be generated again
    }
  } else if (languageChanged && current.banner_source === 'upload') {
    // The stamped disclosure is in the old language and the original file is not kept.
    bannerPath = null;
  }

  const row = await updateDraftLocked(params.restaurantId, params.campaignId, (fresh) => {
    if (bannerTextKey(fresh) !== bannerTextKey(current) || fresh.banner_image !== current.banner_image) {
      throw new PromoStudioBannerError('CONFLICT', 'The campaign changed meanwhile; please try again');
    }
    return {
      ...patch,
      ...(bannerPath !== undefined ? { banner_image: bannerPath } : {}),
    };
  });
  return describeCampaign(row!);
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
  return updateDraftCampaignText({ ...params, patch: { headline } });
}

export async function getDraftBannerPreview(restaurantId: number, campaignId: number) {
  const row = await getOwnedDraftCampaign(restaurantId, campaignId);
  const campaign = await describeCampaign(row);
  const problems: string[] = [];
  const product = (await loadCampaignProducts([row])).get(String(row.menu_food_id)) ?? null;
  const productProblem = campaignProductProblem(row, product);
  if (productProblem) problems.push(productProblem);
  const discountProblem = discountClaimProblem(campaignDiscountClaim(row, campaign.discount), campaign.discount);
  if (!productProblem && discountProblem) problems.push(discountProblem);
  if (!productProblem && campaign.discount_problem) problems.push(campaign.discount_problem);
  if (!campaign.banner_image?.trim()) problems.push('Generate or upload a banner');

  return {
    campaign,
    preview: {
      aspect_ratio: '2:1',
      sponsored_label: sponsoredLabelForHeadline(campaign.headline, campaign.language),
      can_generate: Boolean(
        campaign.product_id && campaign.dish_image?.trim() && campaign.headline?.trim()
      ),
      has_banner: Boolean(campaign.banner_image?.trim()),
      banner_generation_model: campaign.banner_generation_model,
      banner_generated_at: campaign.banner_generated_at,
      can_submit: problems.length === 0,
      problems,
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
  if (campaignRow.menu_food_id == null) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Select a menu product before generating a banner');
  }
  if (!campaignRow.dish_image?.trim()) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Set a dish photo before generating a banner');
  }
  if (!campaignRow.headline?.trim()) {
    throw new PromoStudioBannerError('INVALID_INPUT', 'Headline is required');
  }
  if (
    !params.regenerate &&
    campaignRow.banner_image?.trim() &&
    campaignRow.banner_source !== 'upload'
  ) {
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
  campaignRow: promo_studio_campaigns
) {
  const { cloudflareId: _cloudflareId, ...assets } = await loadBannerAssets(campaignRow);

  let background: Buffer;
  let modelUsed: string;
  if (isPromoBannerMockMode()) {
    background = await composeMockBannerBackground(assets.dish.buffer);
    modelUsed = 'mock-compositor';
  } else {
    const generated = await generatePromoBannerBackground({ dishImage: assets.dish });
    background = await sharp(generated.buffer).jpeg({ quality: 92 }).toBuffer();
    modelUsed = generated.model;
  }
  const backgroundPath = await storePromoImage(
    background,
    'image/jpeg',
    `promo-background-${campaignId}.jpg`,
    promoStudioBannerSubfolder(restaurantId, campaignId)
  );

  // Text may be edited while the model runs: draw the latest text and retry if it changed again.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const latest = await getOwnedDraftCampaign(restaurantId, campaignId);
    const bannerPath = await renderCampaignBanner(latest, { ...assets, background });
    const updated = await updateDraftLocked(restaurantId, campaignId, (fresh) => {
      if (
        fresh.dish_image !== campaignRow.dish_image ||
        fresh.menu_food_id !== campaignRow.menu_food_id
      ) {
        throw new PromoStudioBannerError(
          'CONFLICT',
          'The product changed while the banner was being generated; generate it again'
        );
      }
      if (bannerTextKey(fresh) !== bannerTextKey(latest)) return null;
      return {
        banner_image: bannerPath,
        banner_background_image: backgroundPath,
        banner_source: 'ai',
        banner_mentions_discount: false,
        banner_generation_model: modelUsed,
        banner_generated_at: new Date(),
      };
    });
    if (updated) {
      return {
        campaign: await describeCampaign(updated),
        generation: { model: modelUsed, aspect_ratio: '2:1', stored_path: bannerPath },
      };
    }
  }
  throw new PromoStudioBannerError('CONFLICT', 'The campaign text kept changing; please try again');
}
