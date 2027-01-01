import { Request, Response } from 'express';
import { joiFirstMessage } from '../../utils/apiErrorResponse';
import { getPromoStudioPackageSettings, getPromoStudioSettings } from '../../utils/promoStudio/settings';
import { listAllPackagesAdmin, updatePackageAdmin } from '../../utils/promoStudio/packages/catalog';
import {
  adminGrantPackagePurchase,
  approvePackagePurchase,
  listPendingPurchasesAdmin,
  rejectPackagePurchase,
  updatePromoStudioPackageSettings,
} from '../../utils/promoStudio/packages/purchaseService';
import { listSettlementDeductionsForRestaurant } from '../../utils/promoStudio/settlement/deductionService';
import {
  approveAdminCampaign,
  grantAdminPromoBonusCredits,
  listAdminCampaigns,
  rejectAdminCampaign,
  setAdminCampaignPinned,
  updatePromoStudioSettings,
} from '../../utils/promoStudio/campaignService';
import {
  deleteAdminCampaign,
  endCampaignEarly,
} from '../../utils/promoStudio/campaignManagementService';
import { sendPromoStudioCampaignError } from '../../utils/promoStudio/promoStudioHttp';
import { getRestaurantAdCreditSnapshot } from '../../utils/promoStudio/creditsRead';
import {
  adminPromoStudioBonusBodySchema,
  adminPromoStudioDeleteBodySchema,
  adminPromoStudioListQuerySchema,
  adminPromoStudioPinBodySchema,
  adminPromoStudioRejectBodySchema,
  adminPromoStudioSettingsPatchSchema,
  adminPromoStudioPackagePatchSchema,
  adminPromoStudioPurchaseRejectSchema,
  adminPromoStudioManualPackageGrantSchema,
} from '../../schemas/admin/PromoStudio';

function parseCampaignId(req: Request): number | null {
  const id = Number(req.params.campaignId);
  if (!Number.isFinite(id) || id <= 0) return null;
  return id;
}

function adminIdFromReq(req: Request): number {
  return Number(req.user?.id ?? 0);
}

function formatSettings(settings: Awaited<ReturnType<typeof getPromoStudioSettings>>) {
  return {
    enabled: settings.enabled,
    default_free_credits: settings.defaultFreeCredits,
    default_campaign_duration_days: settings.defaultCampaignDurationDays,
    max_active_banners: settings.maxActiveBanners,
    campaign_discounts_enabled: settings.campaignDiscountsEnabled,
    campaign_discount_restaurant_ids: settings.campaignDiscountRestaurantIds,
  };
}

/**
 * @Route GET /api/admin/promo-studio/settings
 */
export const getAdminPromoStudioSettings = async (_req: Request, res: Response): Promise<any> => {
  try {
    const [settings, packageSettings] = await Promise.all([
      getPromoStudioSettings(),
      getPromoStudioPackageSettings(),
    ]);
    return res.status(200).json({
      status: true,
      msg: 'Success',
      data: {
        ...formatSettings(settings),
        vat_rate_bps: packageSettings.vatRateBps,
        purchase_requires_approval: packageSettings.purchaseRequiresApproval,
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load settings';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route PATCH /api/admin/promo-studio/settings
 */
export const patchAdminPromoStudioSettings = async (req: Request, res: Response): Promise<any> => {
  const validated = adminPromoStudioSettingsPatchSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const updated = await updatePromoStudioSettings({
      enabled: validated.value.enabled,
      defaultFreeCredits: validated.value.default_free_credits,
      defaultCampaignDurationDays: validated.value.default_campaign_duration_days,
      maxActiveBanners: validated.value.max_active_banners,
    });
    const packageUpdated = await updatePromoStudioPackageSettings({
      vat_rate_bps: validated.value.vat_rate_bps,
      purchase_requires_approval: validated.value.purchase_requires_approval,
    });
    return res.status(200).json({
      status: true,
      msg: 'Settings updated',
      data: {
        ...formatSettings(updated),
        vat_rate_bps: packageUpdated.vatRateBps,
        purchase_requires_approval: packageUpdated.purchaseRequiresApproval,
      },
    });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route GET /api/admin/promo-studio/campaigns
 */
export const listAdminPromoStudioCampaigns = async (req: Request, res: Response): Promise<any> => {
  const validated = adminPromoStudioListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const data = await listAdminCampaigns(validated.value);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route POST /api/admin/promo-studio/campaigns/:campaignId/approve
 */
export const approveAdminPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const adminId = adminIdFromReq(req);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });

  try {
    const campaign = await approveAdminCampaign({ campaignId, adminId });
    return res.status(200).json({ status: true, msg: 'Campaign approved', data: campaign });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route POST /api/admin/promo-studio/campaigns/:campaignId/reject
 */
export const rejectAdminPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const adminId = adminIdFromReq(req);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });

  const validated = adminPromoStudioRejectBodySchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const campaign = await rejectAdminCampaign({
      campaignId,
      adminId,
      reason: validated.value.reason,
    });
    return res.status(200).json({ status: true, msg: 'Campaign rejected', data: campaign });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route PATCH /api/admin/promo-studio/campaigns/:campaignId/pin
 */
export const pinAdminPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const validated = adminPromoStudioPinBodySchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const campaign = await setAdminCampaignPinned({
      campaignId,
      pinned: validated.value.pinned,
    });
    return res.status(200).json({
      status: true,
      msg: validated.value.pinned ? 'Campaign pinned' : 'Campaign unpinned',
      data: campaign,
    });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

/**
 * @Route POST /api/admin/promo-studio/campaigns/:campaignId/end
 */
export const endAdminPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const adminId = adminIdFromReq(req);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });

  try {
    const result = await endCampaignEarly({ campaignId, actor: 'admin', actorId: adminId });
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
 * @Route DELETE /api/admin/promo-studio/campaigns/:campaignId
 */
export const deleteAdminPromoStudioCampaign = async (req: Request, res: Response): Promise<any> => {
  const campaignId = parseCampaignId(req);
  if (!campaignId) return res.status(400).json({ status: false, msg: 'Invalid campaign id' });

  const adminId = adminIdFromReq(req);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });

  const validated = adminPromoStudioDeleteBodySchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const result = await deleteAdminCampaign({
      campaignId,
      adminId,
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
 * @Route GET /api/admin/promo-studio/restaurants/:restaurantId/credits
 */
export const getAdminRestaurantPromoCredits = async (req: Request, res: Response): Promise<any> => {
  const restaurantId = Number(req.params.restaurantId);
  if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }
  try {
    const data = await getRestaurantAdCreditSnapshot(restaurantId);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load credits';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route POST /api/admin/promo-studio/credits/bonus
 */
export const postAdminPromoStudioBonusCredits = async (req: Request, res: Response): Promise<any> => {
  const adminId = adminIdFromReq(req);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });

  const validated = adminPromoStudioBonusBodySchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }

  try {
    const result = await grantAdminPromoBonusCredits({
      restaurantId: validated.value.restaurant_id,
      amount: validated.value.amount,
      idempotencyKey: validated.value.idempotency_key,
      adminId,
      note: validated.value.note,
    });
    return res.status(200).json({ status: true, msg: 'Bonus credits granted', data: result });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

export const listAdminPromoStudioPackages = async (_req: Request, res: Response): Promise<any> => {
  try {
    const packages = await listAllPackagesAdmin();
    return res.status(200).json({ status: true, msg: 'Success', data: { packages } });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load packages';
    return res.status(500).json({ status: false, msg });
  }
};

export const patchAdminPromoStudioPackage = async (req: Request, res: Response): Promise<any> => {
  const packageId = Number(req.params.packageId);
  if (!Number.isFinite(packageId) || packageId <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid package id' });
  }
  const validated = adminPromoStudioPackagePatchSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }
  try {
    const pkg = await updatePackageAdmin(packageId, validated.value);
    return res.status(200).json({ status: true, msg: 'Package updated', data: pkg });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

export const listAdminPromoStudioPurchases = async (req: Request, res: Response): Promise<any> => {
  try {
    const page = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 25);
    const data = await listPendingPurchasesAdmin(page, limit);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

export const approveAdminPromoStudioPurchase = async (req: Request, res: Response): Promise<any> => {
  const adminId = adminIdFromReq(req);
  const purchaseId = Number(req.params.purchaseId);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });
  if (!Number.isFinite(purchaseId) || purchaseId <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid purchase id' });
  }
  try {
    const data = await approvePackagePurchase(purchaseId, adminId);
    return res.status(200).json({ status: true, msg: 'Purchase approved', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

export const rejectAdminPromoStudioPurchase = async (req: Request, res: Response): Promise<any> => {
  const adminId = adminIdFromReq(req);
  const purchaseId = Number(req.params.purchaseId);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });
  const validated = adminPromoStudioPurchaseRejectSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }
  try {
    const data = await rejectPackagePurchase({
      purchaseId,
      adminId,
      reason: validated.value.reason,
    });
    return res.status(200).json({ status: true, msg: 'Purchase rejected', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};

export const getAdminRestaurantSettlementDeductions = async (
  req: Request,
  res: Response
): Promise<any> => {
  const restaurantId = Number(req.params.restaurantId);
  if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }
  try {
    const data = await listSettlementDeductionsForRestaurant(restaurantId);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Failed to load deductions';
    return res.status(500).json({ status: false, msg });
  }
};

export const postAdminPromoStudioManualPackageGrant = async (
  req: Request,
  res: Response
): Promise<any> => {
  const adminId = adminIdFromReq(req);
  if (!adminId) return res.status(401).json({ status: false, msg: 'Admin context required' });
  const validated = adminPromoStudioManualPackageGrantSchema.validate(req.body, {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: joiFirstMessage(validated.error) });
  }
  try {
    const data = await adminGrantPackagePurchase({
      restaurantId: validated.value.restaurant_id,
      packageSlug: validated.value.package_slug,
      idempotencyKey: validated.value.idempotency_key,
      adminId,
      waiveSettlementDeduction: validated.value.waive_settlement_deduction,
    });
    return res.status(200).json({ status: true, msg: 'Package granted', data });
  } catch (e) {
    return sendPromoStudioCampaignError(res, e);
  }
};