/**
 * The one place that decides which discount a product gets. Menu, cart, quote, checkout and
 * carousel all use it, so they cannot disagree.
 *
 * A product gets the larger of its own menu discount and any live campaign discount, never both.
 * Both are restaurant-funded. Campaign discounts apply only while the global switch is on and the
 * restaurant is on the allowlist (both off by default).
 */
import prisma from '../../config/database';

export const CAMPAIGN_DISCOUNTS_ENABLED_KEY = 'promo_campaign_discounts_enabled';
export const CAMPAIGN_DISCOUNTS_RESTAURANTS_KEY = 'promo_campaign_discounts_restaurant_ids';

export type CampaignDiscount = {
  campaignId: number;
  restaurantId: number;
  scope: 'product' | 'restaurant';
  foodId: number | null;
  type: 'percent' | 'amount';
  value: number;
};

export type DiscountableFood = {
  id: unknown;
  restaurant_id: unknown;
  discount: unknown;
  discount_type?: string | null;
};

export type EffectiveDiscount = {
  /** Money off one unit (food + variations; add-ons are never discounted). */
  amount: number;
  type: string;
  value: number;
  source: 'product' | 'campaign' | null;
  campaignId: number | null;
};

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function productDiscountAmount(
  food: { discount: unknown; discount_type?: string | null },
  unitPrice: number
): number {
  const discount = Number(food.discount) || 0;
  if (discount <= 0) return 0;
  if (food.discount_type === 'percent') {
    return roundMoney((unitPrice * discount) / 100);
  }
  return roundMoney(Math.min(discount, unitPrice));
}

export function effectiveDiscount(
  food: DiscountableFood,
  unitPrice: number,
  campaigns: CampaignDiscount[] = []
): EffectiveDiscount {
  const amount = productDiscountAmount(food, unitPrice);
  let best: EffectiveDiscount = {
    amount,
    type: food.discount_type ?? 'percent',
    value: Number(food.discount) || 0,
    source: amount > 0 ? 'product' : null,
    campaignId: null,
  };
  for (const c of campaigns) {
    if (c.restaurantId !== Number(food.restaurant_id)) continue;
    if (c.scope === 'product' && c.foodId !== Number(food.id)) continue;
    const off = productDiscountAmount({ discount: c.value, discount_type: c.type }, unitPrice);
    // A tie stays with the product's own discount.
    if (off > best.amount) {
      best = { amount: off, type: c.type, value: c.value, source: 'campaign', campaignId: c.campaignId };
    }
  }
  return best;
}

/** `discount` / `discount_type` as existing apps read them, plus attribution when a campaign wins. */
export function productDiscountFields(
  food: DiscountableFood,
  unitPrice: number,
  campaigns: CampaignDiscount[] = []
) {
  const best = effectiveDiscount(food, unitPrice, campaigns);
  if (best.source !== 'campaign') {
    return { discount: Number(food.discount), discount_type: food.discount_type ?? 'percent' };
  }
  return {
    discount: best.value,
    discount_type: best.type,
    discounted_price: roundMoney(unitPrice - best.amount),
    discount_source: 'campaign' as const,
    promo_campaign_id: best.campaignId,
  };
}

export function parseRestaurantAllowlist(raw: string | null | undefined): number[] {
  return [...new Set((raw ?? '').match(/\d+/g)?.map(Number).filter((id) => id > 0) ?? [])];
}

/** Read from the database every time, so turning the switch off takes effect on every instance. */
export async function getCampaignDiscountRollout(): Promise<{
  enabled: boolean;
  restaurantIds: number[];
}> {
  const rows = await prisma.business_settings.findMany({
    where: { key: { in: [CAMPAIGN_DISCOUNTS_ENABLED_KEY, CAMPAIGN_DISCOUNTS_RESTAURANTS_KEY] } },
    orderBy: { id: 'asc' },
    select: { key: true, value: true },
  });
  const value = (key: string) => rows.find((r) => r.key === key)?.value ?? null;
  const flag = value(CAMPAIGN_DISCOUNTS_ENABLED_KEY);
  return {
    enabled: flag === '1' || flag === 'true',
    restaurantIds: parseRestaurantAllowlist(value(CAMPAIGN_DISCOUNTS_RESTAURANTS_KEY)),
  };
}

export async function isCampaignDiscountAllowed(restaurantId: number): Promise<boolean> {
  const rollout = await getCampaignDiscountRollout();
  return rollout.enabled && rollout.restaurantIds.includes(restaurantId);
}

/** Approved, started, not expired, cancelled or deleted. Does not wait for the expiry worker. */
function liveCampaignWhere(now: Date) {
  return {
    status: 'active' as const,
    deleted_at: null,
    approved_at: { not: null },
    starts_at: { lte: now },
    expires_at: { gt: now },
    promo_discount_type: { not: null },
  };
}

/** Live campaign discounts for these restaurants; all allowed restaurants when omitted. */
export async function loadCampaignDiscounts(
  restaurantIds?: Array<number | bigint | unknown>,
  now = new Date()
): Promise<CampaignDiscount[]> {
  const rollout = await getCampaignDiscountRollout();
  if (!rollout.enabled) return [];
  const wanted = restaurantIds && new Set(restaurantIds.map(Number));
  const ids = rollout.restaurantIds.filter((id) => !wanted || wanted.has(id));
  if (!ids.length) return [];

  const rows = await prisma.promo_studio_campaigns.findMany({
    where: { ...liveCampaignWhere(now), restaurant_id: { in: ids.map((id) => BigInt(id)) } },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      restaurant_id: true,
      menu_food_id: true,
      promo_scope: true,
      promo_discount_type: true,
      promo_discount_value: true,
    },
  });
  return rows.map((row) => ({
    campaignId: Number(row.id),
    restaurantId: Number(row.restaurant_id),
    scope: row.promo_scope === 'restaurant' ? 'restaurant' : 'product',
    foodId: row.menu_food_id != null ? Number(row.menu_food_id) : null,
    type: row.promo_discount_type === 'percent' ? 'percent' : 'amount',
    value: Number(row.promo_discount_value),
  }));
}
