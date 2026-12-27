import {
  PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_CAMPAIGN_DURATION_DAYS,
  PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_FREE_CREDITS,
  PROMO_STUDIO_BUSINESS_SETTING_ENABLED,
  PROMO_STUDIO_BUSINESS_SETTING_MAX_ACTIVE_BANNERS,
  PROMO_STUDIO_BUSINESS_SETTING_PURCHASE_REQUIRES_APPROVAL,
  PROMO_STUDIO_BUSINESS_SETTING_VAT_RATE_BPS,
} from './constants';
import {
  getBusinessSettingFlag,
  getBusinessSettingNumber,
} from '../consumer/businessSettings';
import { getCampaignDiscountRollout } from '../pricing/promoDiscount';

export type PromoStudioSettings = {
  enabled: boolean;
  defaultFreeCredits: number;
  defaultCampaignDurationDays: number;
  maxActiveBanners: number;
  campaignDiscountsEnabled: boolean;
  campaignDiscountRestaurantIds: number[];
};

export type PromoStudioPackageSettings = {
  vatRateBps: number;
  purchaseRequiresApproval: boolean;
};

const DEFAULTS: PromoStudioSettings = {
  enabled: false,
  defaultFreeCredits: 2,
  defaultCampaignDurationDays: 7,
  maxActiveBanners: 3,
  campaignDiscountsEnabled: false,
  campaignDiscountRestaurantIds: [],
};

const PACKAGE_DEFAULTS: PromoStudioPackageSettings = {
  vatRateBps: 1800,
  purchaseRequiresApproval: false,
};

export async function getPromoStudioSettings(): Promise<PromoStudioSettings> {
  const [enabled, defaultFreeCredits, defaultCampaignDurationDays, maxActiveBanners] =
    await Promise.all([
      getBusinessSettingFlag(PROMO_STUDIO_BUSINESS_SETTING_ENABLED),
      getBusinessSettingNumber(
        PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_FREE_CREDITS,
        DEFAULTS.defaultFreeCredits
      ),
      getBusinessSettingNumber(
        PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_CAMPAIGN_DURATION_DAYS,
        DEFAULTS.defaultCampaignDurationDays
      ),
      getBusinessSettingNumber(
        PROMO_STUDIO_BUSINESS_SETTING_MAX_ACTIVE_BANNERS,
        DEFAULTS.maxActiveBanners
      ),
    ]);

  const rollout = await getCampaignDiscountRollout();
  return {
    campaignDiscountsEnabled: rollout.enabled,
    campaignDiscountRestaurantIds: rollout.restaurantIds,
    enabled,
    defaultFreeCredits: clampPositiveInt(defaultFreeCredits, DEFAULTS.defaultFreeCredits),
    defaultCampaignDurationDays: clampPositiveInt(
      defaultCampaignDurationDays,
      DEFAULTS.defaultCampaignDurationDays
    ),
    maxActiveBanners: clampPositiveInt(maxActiveBanners, DEFAULTS.maxActiveBanners),
  };
}

function clampPositiveInt(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.floor(value);
}

export async function getPromoStudioPackageSettings(): Promise<PromoStudioPackageSettings> {
  const [vatRateBps, purchaseRequiresApproval] = await Promise.all([
    getBusinessSettingNumber(PROMO_STUDIO_BUSINESS_SETTING_VAT_RATE_BPS, PACKAGE_DEFAULTS.vatRateBps),
    getBusinessSettingFlag(PROMO_STUDIO_BUSINESS_SETTING_PURCHASE_REQUIRES_APPROVAL),
  ]);
  const bps = Math.floor(vatRateBps);
  return {
    vatRateBps: bps >= 0 && bps <= 10_000 ? bps : PACKAGE_DEFAULTS.vatRateBps,
    purchaseRequiresApproval: Boolean(purchaseRequiresApproval),
  };
}