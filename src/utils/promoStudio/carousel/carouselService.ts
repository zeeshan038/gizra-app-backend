import { Prisma, promo_studio_campaign_status } from '@prisma/client';
import prisma from '../../../config/database';
import { publicMediaUrl } from '../../mediaStorage';
import { restaurantIdsInCustomerZones } from '../../consumer/restaurantZoneEligibility';
import {
  availabilityMapForRestaurants,
  DISCOVER_RESTAURANT_SELECT,
} from '../../consumer/restaurantDiscoverHelpers';
import { getPromoStudioSettings } from '../settings';
import { isPromoStudioCampaignLive } from '../campaignLifecycle';
import { resolveBannerLanguage, PromoBannerLanguage, sponsoredLabel } from '../bannerLanguage';
import { loadCampaignProducts } from '../campaignService';
import {
  PromoProductDiscount,
  campaignBannerDiscount,
  campaignDiscountStatus,
  discountOnProduct,
  isPromoProductAvailable,
} from '../productDiscount';
import { getCampaignDiscountRollout, loadCampaignDiscounts } from '../../pricing/promoDiscount';
import { createCarouselSessionToken, shuffleArray } from './carouselSession';
import { isRestaurantDeliverableToCustomer } from './deliveryEligibility';

export type ConsumerCarouselBanner = {
  campaign_id: number;
  restaurant_id: number;
  restaurant_name: string;
  banner_url: string;
  headline: string;
  sponsored_label: string;
  expires_at: string;
  is_pinned: boolean;
  /** null for older campaigns without a product, or when that product is unavailable. */
  product_id: number | null;
  product_name: string | null;
  supporting_text: string | null;
  footer_text: string | null;
  language: PromoBannerLanguage;
  /** Live product discount, identical to the one checkout applies. */
  discount: PromoProductDiscount | null;
  /** True when the artwork itself already shows this discount; do not draw a second badge. */
  discount_in_banner: boolean;
};

export type ConsumerCarouselResult = {
  enabled: boolean;
  max_rotation_banners: number;
  carousel_session_id: string;
  carousel_session_token: string;
  banners: ConsumerCarouselBanner[];
};

type CampaignRow = {
  id: bigint;
  restaurant_id: bigint;
  headline: string;
  banner_image: string | null;
  expires_at: Date | null;
  is_pinned: boolean;
  status: string;
  approved_at: Date | null;
  menu_food_id: bigint | null;
  supporting_text: string | null;
  footer_text: string | null;
  language: string | null;
  banner_source: string | null;
  claimed_discount_type: string | null;
  claimed_discount_value: Prisma.Decimal | null;
  promo_scope: string | null;
  promo_discount_type: string | null;
  promo_discount_value: Prisma.Decimal | null;
};

async function filterDeliverableRestaurantIds(params: {
  restaurantIds: number[];
  destinationLat: number;
  destinationLng: number;
}): Promise<Set<number>> {
  const eligible = new Set<number>();
  await Promise.all(
    params.restaurantIds.map(async (restaurantId) => {
      const ok = await isRestaurantDeliverableToCustomer({
        restaurantId,
        destinationLat: params.destinationLat,
        destinationLng: params.destinationLng,
      });
      if (ok) eligible.add(restaurantId);
    })
  );
  return eligible;
}

function emptyCarousel(maxRotation: number): ConsumerCarouselResult {
  const session = createCarouselSessionToken({ zoneIds: [], campaignIds: [] });
  return {
    enabled: false,
    max_rotation_banners: maxRotation,
    carousel_session_id: session.carousel_session_id,
    carousel_session_token: session.carousel_session_token,
    banners: [],
  };
}

export async function buildConsumerPromoStudioCarousel(params: {
  zoneIds: number[];
  coords: { lat: number; lng: number } | null;
}): Promise<ConsumerCarouselResult> {
  const settings = await getPromoStudioSettings();
  const maxRotation = settings.maxActiveBanners;

  if (!settings.enabled) {
    return emptyCarousel(maxRotation);
  }

  const zoneRestaurantIds = await restaurantIdsInCustomerZones(params.zoneIds);
  if (!zoneRestaurantIds.length) {
    return { ...emptyCarousel(maxRotation), enabled: true };
  }

  const now = new Date();
  const campaigns = await prisma.promo_studio_campaigns.findMany({
    where: {
      status: 'active',
      deleted_at: null,
      approved_at: { not: null },
      expires_at: { gt: now },
      banner_image: { not: null },
      restaurant_id: { in: zoneRestaurantIds.map((id) => BigInt(id)) },
    },
    select: {
      id: true,
      restaurant_id: true,
      headline: true,
      banner_image: true,
      expires_at: true,
      is_pinned: true,
      status: true,
      approved_at: true,
      menu_food_id: true,
      supporting_text: true,
      footer_text: true,
      language: true,
      banner_source: true,
      claimed_discount_type: true,
      claimed_discount_value: true,
      promo_scope: true,
      promo_discount_type: true,
      promo_discount_value: true,
    },
  });

  const liveCampaigns = campaigns.filter((c) =>
    isPromoStudioCampaignLive({
      status: c.status as promo_studio_campaign_status,
      expires_at: c.expires_at,
      now,
    })
  ) as CampaignRow[];

  if (!liveCampaigns.length) {
    return { ...emptyCarousel(maxRotation), enabled: true };
  }

  const restaurantIds = [...new Set(liveCampaigns.map((c) => Number(c.restaurant_id)))];
  const restaurants = await prisma.restaurants.findMany({
    where: {
      id: { in: restaurantIds.map((id) => BigInt(id)) },
      status: true,
      active: true,
      delivery: true,
    },
    select: {
      ...DISCOVER_RESTAURANT_SELECT,
      zone_id: true,
    },
  });

  const availabilityMap = await availabilityMapForRestaurants(restaurants);
  let openRestaurantIds = new Set(
    restaurants
      .filter((r) => availabilityMap.get(r.id.toString())?.can_order === true)
      .map((r) => Number(r.id))
  );

  if (params.coords) {
    const deliverable = await filterDeliverableRestaurantIds({
      restaurantIds: [...openRestaurantIds],
      destinationLat: params.coords.lat,
      destinationLng: params.coords.lng,
    });
    openRestaurantIds = deliverable;
  }

  const restaurantById = new Map(restaurants.map((r) => [Number(r.id), r]));
  const products = await loadCampaignProducts(liveCampaigns);
  const productFor = (c: CampaignRow) => {
    const product = products.get(String(c.menu_food_id));
    return isPromoProductAvailable(product, Number(c.restaurant_id)) ? product : null;
  };
  const campaignDiscounts = await loadCampaignDiscounts(restaurantIds);
  const rollout = await getCampaignDiscountRollout();
  // What checkout would give on the advertised product right now.
  const discountFor = (c: CampaignRow) => {
    const product = productFor(c);
    return product ? discountOnProduct(product, campaignDiscounts) : null;
  };
  // What this campaign itself backs, used to decide whether its banner is still true.
  const bannerDiscountFor = (c: CampaignRow) => {
    const product = productFor(c);
    if (!product) return null;
    const allowed = rollout.enabled && rollout.restaurantIds.includes(Number(c.restaurant_id));
    return campaignBannerDiscount(c, product, allowed);
  };
  const eligibleCampaigns = liveCampaigns.filter((c) => {
    if (!openRestaurantIds.has(Number(c.restaurant_id))) return false;
    if (!c.banner_source) return true; // campaign predates product banners
    return productFor(c) !== null && campaignDiscountStatus(c, bannerDiscountFor(c)) !== 'stale';
  });

  if (!eligibleCampaigns.length) {
    return { ...emptyCarousel(maxRotation), enabled: true };
  }

  const pinned = eligibleCampaigns.find((c) => c.is_pinned);
  const nonPinned = eligibleCampaigns.filter((c) => !c.is_pinned);
  const shuffled = shuffleArray(nonPinned);
  const ordered: CampaignRow[] = [];
  if (pinned) ordered.push(pinned);
  for (const c of shuffled) {
    if (pinned && c.id === pinned.id) continue;
    ordered.push(c);
  }
  const rotated = ordered.slice(0, maxRotation);

  const banners: ConsumerCarouselBanner[] = rotated.map((c) => {
    const restaurant = restaurantById.get(Number(c.restaurant_id));
    const bannerPath = c.banner_image?.trim() ?? '';
    const product = productFor(c);
    const language = resolveBannerLanguage(c.language, c.headline);
    const discount = discountFor(c);
    return {
      campaign_id: Number(c.id),
      restaurant_id: Number(c.restaurant_id),
      restaurant_name: restaurant?.name ?? '',
      banner_url: publicMediaUrl(bannerPath) ?? bannerPath ?? '',
      headline: c.headline,
      sponsored_label: sponsoredLabel(language),
      expires_at: c.expires_at!.toISOString(),
      is_pinned: Boolean(c.is_pinned),
      product_id: product ? Number(product.id) : null,
      product_name: product?.name ?? null,
      supporting_text: c.supporting_text,
      footer_text: c.footer_text,
      language,
      discount,
      discount_in_banner:
        c.claimed_discount_type != null &&
        (discount == null ||
          (discount.type === c.claimed_discount_type &&
            discount.value === Number(c.claimed_discount_value))),
    };
  });

  const session = createCarouselSessionToken({
    zoneIds: params.zoneIds,
    campaignIds: rotated.map((c) => Number(c.id)),
  });

  return {
    enabled: true,
    max_rotation_banners: maxRotation,
    carousel_session_id: session.carousel_session_id,
    carousel_session_token: session.carousel_session_token,
    banners,
  };
}