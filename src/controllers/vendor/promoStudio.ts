import { isCampaignDiscountAllowed } from '../../utils/pricing/promoDiscount';
import { Request, Response } from 'express';
import { getVendorContext } from '../../utils/vendor/context';
import { sendApiError, joiFirstMessage } from '../../utils/apiErrorResponse';
import { getRestaurantAdCreditSnapshot } from '../../utils/promoStudio/creditsRead';
import { PROMO_STUDIO_CREDIT_RESERVE_AMOUNT } from '../../utils/promoStudio/constants';
import {
  PROMO_BANNER_LANGUAGES,
  PROMO_FOOTER_TEXT_MAX,
  PROMO_HEADLINE_MAX,
  PROMO_SUPPORTING_TEXT_MAX,
} from '../../utils/promoStudio/bannerLanguage';
import { getPromoStudioSettings } from '../../utils/promoStudio/settings';
import {
  createVendorDraftCampaign,
  getVendorCampaign,
  listVendorCampaigns,
  submitVendorCampaign,
} from '../../utils/promoStudio/campaignService';
import { sendPromoStudioBannerError, sendPromoStudioCampaignError } from '../../utils/promoStudio/promoStudioHttp';
import { publishAdminPromoStudioCampaignSubmitted } from '../../sockets/publish';
import {
  generateDraftCampaignBanner,
  getDraftBannerPreview,
  listRestaurantDishPhotos,
  setDraftCampaignDishFromFood,
  setDraftCampaignDishUpload,
  setDraftCampaignBannerUpload,
  updateDraftCampaignHeadline,
  updateDraftCampaignText,
} from '../../utils/promoStudio/banner/bannerGenerationService';
import {
  vendorPromoStudioBannerUploadSchema,
  vendorPromoStudioDeleteBodySchema,
  vendorPromoStudioDraftBodySchema,
  vendorPromoStudioDraftPatchSchema,
  vendorPromoStudioHeadlineSchema,
  vendorPromoStudioListQuerySchema,
} from '../../schemas/vendor/PromoStudio';
import {
  deleteVendorCampaign,
  endCampaignEarly,
  withdrawVendorCampaign,
} from '../../utils/promoStudio/campaignManagementService';
import {
  vendorPackageListQuerySchema,
  vendorPackagePurchaseSchema,
} from '../../schemas/vendor/PromoStudioPackages';
import { listActivePackagesForVendor } from '../../utils/promoStudio/packages/catalog';
import {
  createPackagePurchase,
  listRestaurantPurchases,
} from '../../utils/promoStudio/packages/purchaseService';
import { listSettlementDeductionsForRestaurant } from '../../utils/promoStudio/settlement/deductionService';

function parseCampaignId(req: Request): number | null {
  const id = Number(req.params.campaignId);
  if (!Number.isFinite(id) || id <= 0) return null;
  return id;
}

/**
 * @Route POST /api/vendor/promo-studio/campaigns
 */
export const postVendorPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const validated = vendorPromoStudioDraftBodySchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const campaign = await createVendorDraftCampaign({
      restaurantId: ctx.restaurantId,
      headline: validated.value.headline,
      supporting_text: validated.value.supporting_text,
      footer_text: validated.value.footer_text,
      language: validated.value.language,
    });
    return res.status(201).json({ status: true, msg: 'Draft campaign created', data: campaign });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route PATCH /api/vendor/promo-studio/campaigns/:campaignId
 */
export const patchVendorPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const validated = vendorPromoStudioDraftPatchSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const patch = { ...validated.value };
    for (const key of ['supporting_text', 'footer_text'] as const) {
      if (patch[key] !== undefined) patch[key] = patch[key] || null;
    }
    const campaign = await updateDraftCampaignText({
      restaurantId: ctx.restaurantId,
      campaignId,
      patch,
    });
    return res.status(200).json({ status: true, msg: 'Campaign updated', data: campaign });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

/**
 * @Route GET /api/vendor/promo-studio/campaigns
 */
export const listVendorPromoStudioCampaigns = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const validated = vendorPromoStudioListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const data = await listVendorCampaigns(
      ctx.restaurantId,
      validated.value.page,
      validated.value.limit
    );
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route GET /api/vendor/promo-studio/campaigns/:campaignId
 */
export const getVendorPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const campaign = await getVendorCampaign(ctx.restaurantId, campaignId);
    return res.status(200).json({ status: true, msg: 'Success', data: campaign });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route POST /api/vendor/promo-studio/campaigns/:campaignId/submit
 */
export const submitVendorPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const { campaign, admin_notify } = await submitVendorCampaign({
      restaurantId: ctx.restaurantId,
      campaignId,
    });
    if (admin_notify) {
      publishAdminPromoStudioCampaignSubmitted(admin_notify);
    }
    return res.status(200).json({ status: true, msg: 'Campaign submitted for review', data: campaign });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route POST /api/vendor/promo-studio/campaigns/:campaignId/withdraw
 */
export const withdrawVendorPromoStudioCampaign = async (
  req: Request,
  res: Response
): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const result = await withdrawVendorCampaign({
      restaurantId: ctx.restaurantId,
      campaignId,
    });
    return res.status(200).json({
      status: true,
      msg: 'Submission withdrawn',
      data: result,
    });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route POST /api/vendor/promo-studio/campaigns/:campaignId/end
 */
export const endVendorPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const result = await endCampaignEarly({
      campaignId,
      actor: 'vendor',
      actorId: ctx.vendorId,
      restaurantId: ctx.restaurantId,
    });
    return res.status(200).json({
      status: true,
      msg: 'Campaign ended',
      data: result,
    });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route DELETE /api/vendor/promo-studio/campaigns/:campaignId
 */
export const deleteVendorPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const validated = vendorPromoStudioDeleteBodySchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const result = await deleteVendorCampaign({
      restaurantId: ctx.restaurantId,
      vendorId: ctx.vendorId,
      campaignId,
      reason: validated.value.reason,
    });
    return res.status(200).json({
      status: true,
      msg: 'Campaign deleted',
      data: result,
    });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route GET /api/vendor/promo-studio/config
 */
export const getVendorPromoStudioConfig = async (req: Request, res: Response): Promise<any> => {
  try {
    const ctx = getVendorContext(req);
    const campaignDiscountsAllowed = ctx
      ? await isCampaignDiscountAllowed(ctx.restaurantId)
      : false;
    const settings = await getPromoStudioSettings();
    const base = settings.defaultCampaignDurationDays;
    const options = [...new Set([base, 7, 14, 21, 30].filter((n) => n >= 1 && n <= 365))].sort(
      (a, b) => a - b
    );
    return res.status(200).json({
      status: true,
      msg: 'Success',
      data: {
        default_campaign_duration_days: base,
        duration_options: options,
        credits_per_sponsored_campaign: PROMO_STUDIO_CREDIT_RESERVE_AMOUNT,
        banner_languages: PROMO_BANNER_LANGUAGES,
        campaign_discounts_allowed: campaignDiscountsAllowed,
        text_limits: {
          headline: PROMO_HEADLINE_MAX,
          supporting_text: PROMO_SUPPORTING_TEXT_MAX,
          footer_text: PROMO_FOOTER_TEXT_MAX,
        },
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load config';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/vendor/promo-studio/credits
 */
/**
 * @Route GET /api/vendor/promo-studio/dish-photos
 */
export const listVendorPromoStudioDishPhotos = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  try {
    const items = await listRestaurantDishPhotos(ctx.restaurantId);
    return res.status(200).json({ status: true, msg: 'Success', data: { items } });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

/**
 * @Route POST /api/vendor/promo-studio/campaigns/:campaignId/dish-photo
 */
export const postVendorPromoStudioDishPhoto = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const file = req.file;
    const foodId = Number(req.body?.food_id);
    const hasFood = Number.isFinite(foodId) && foodId > 0;
    if (file) {
      if (hasFood) {
        await setDraftCampaignDishFromFood({ restaurantId: ctx.restaurantId, campaignId, foodId });
      }
      const campaign = await setDraftCampaignDishUpload({
        restaurantId: ctx.restaurantId,
        campaignId,
        buffer: file.buffer,
        mimetype: file.mimetype,
        originalName: file.originalname,
      });
      return res.status(200).json({ status: true, msg: 'Dish photo saved', data: campaign });
    }

    if (hasFood) {
      const campaign = await setDraftCampaignDishFromFood({
        restaurantId: ctx.restaurantId,
        campaignId,
        foodId,
      });
      return res.status(200).json({ status: true, msg: 'Product selected', data: campaign });
    }

    return res.status(400).json({
      status: false,
      msg: 'Provide food_id (JSON/multipart field) or upload dish_image file',
    });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

/**
 * @Route POST /api/vendor/promo-studio/campaigns/:campaignId/banner/upload
 */
export const postVendorPromoStudioBannerUpload = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });
  if (!req.file) {
    return res.status(400).json({ status: false, msg: 'Upload a banner_image file' });
  }
  const validated = vendorPromoStudioBannerUploadSchema.validate(req.body ?? {}, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const campaign = await setDraftCampaignBannerUpload({
      restaurantId: ctx.restaurantId,
      campaignId,
      buffer: req.file.buffer,
      mentionsDiscount: validated.value.mentions_discount,
    });
    return res.status(200).json({ status: true, msg: 'Banner uploaded', data: campaign });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

/**
 * @Route PATCH /api/vendor/promo-studio/campaigns/:campaignId/headline
 */
export const patchVendorPromoStudioHeadline = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const validated = vendorPromoStudioHeadlineSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const campaign = await updateDraftCampaignHeadline({
      restaurantId: ctx.restaurantId,
      campaignId,
      headline: validated.value.headline,
    });
    return res.status(200).json({ status: true, msg: 'Headline updated', data: campaign });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

/**
 * @Route GET /api/vendor/promo-studio/campaigns/:campaignId/banner/preview
 */
export const getVendorPromoStudioBannerPreview = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const data = await getDraftBannerPreview(ctx.restaurantId, campaignId);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

/**
 * @Route POST /api/vendor/promo-studio/campaigns/:campaignId/banner/generate
 */
export const postVendorPromoStudioBannerGenerate = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const data = await generateDraftCampaignBanner({
      restaurantId: ctx.restaurantId,
      campaignId,
      regenerate: false,
    });
    return res.status(200).json({ status: true, msg: 'Banner generated', data });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

/**
 * @Route POST /api/vendor/promo-studio/campaigns/:campaignId/banner/regenerate
 */
export const postVendorPromoStudioBannerRegenerate = async (
  req: Request,
  res: Response
): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  try {
    const data = await generateDraftCampaignBanner({
      restaurantId: ctx.restaurantId,
      campaignId,
      regenerate: true,
    });
    return res.status(200).json({ status: true, msg: 'Banner regenerated', data });
  } catch (e) {
    return sendPromoStudioBannerError(res, e);
  }
};

export const getVendorPromoStudioCredits = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  try {
    const data = await getRestaurantAdCreditSnapshot(ctx.restaurantId);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load credits';
    return res.status(500).json({ status: false, msg });
  }
};

export const listVendorPromoStudioPackages = async (_req: Request, res: Response): Promise<any> => {
  try {
    const packages = await listActivePackagesForVendor();
    return res.status(200).json({ status: true, msg: 'Success', data: { packages } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load packages';
    return res.status(500).json({ status: false, msg });
  }
};

export const postVendorPromoStudioPackagePurchase = async (
  req: Request,
  res: Response
): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const validated = vendorPackagePurchaseSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const data = await createPackagePurchase({
      restaurantId: ctx.restaurantId,
      packageSlug: validated.value.package_slug,
      idempotencyKey: validated.value.idempotency_key,
      settlementConsentAt: new Date(),
    });
    return res.status(201).json({ status: true, msg: 'Purchase recorded', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

export const listVendorPromoStudioPurchases = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  const validated = vendorPackageListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const data = await listRestaurantPurchases(
      ctx.restaurantId,
      validated.value.page,
      validated.value.limit
    );
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

export const getVendorPromoStudioSettlementDeductions = async (
  req: Request,
  res: Response
): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) return sendApiError(res, 403, 'Restaurant context not found for vendor');

  try {
    const data = await listSettlementDeductionsForRestaurant(ctx.restaurantId);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load deductions';
    return res.status(500).json({ status: false, msg });
  }
};