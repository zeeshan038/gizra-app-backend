import { food as FoodRow, promo_studio_campaigns } from '@prisma/client';
import {
  effectiveDiscount,
  productDiscountAmount,
  type CampaignDiscount,
} from '../pricing/promoDiscount';
import { publicFoodMediaUrl } from '../mediaStorage';
import { PromoStudioCampaignError } from './errors';

/** A product discount as shown next to a banner; checkout is what applies it. */
export type PromoProductDiscount = {
  type: 'percent' | 'amount';
  value: number;
  original_price: number;
  discounted_price: number;
};

export const PROMO_PRODUCT_SELECT = {
  id: true,
  name: true,
  image: true,
  price: true,
  discount: true,
  discount_type: true,
  status: true,
  is_draft: true,
  restaurant_id: true,
} as const;

export type PromoProductRow = Pick<FoodRow, keyof typeof PROMO_PRODUCT_SELECT>;

export function isPromoProductAvailable(
  product: PromoProductRow | null | undefined,
  restaurantId: number
): product is PromoProductRow {
  return Boolean(
    product &&
      product.status &&
      Number(product.is_draft) === 0 &&
      Number(product.restaurant_id) === restaurantId
  );
}

export function currentProductDiscount(
  product: Pick<PromoProductRow, 'price' | 'discount' | 'discount_type'>
): PromoProductDiscount | null {
  const value = Number(product.discount) || 0;
  if (value <= 0) return null;
  const original = Number(product.price) || 0;
  const reduction = productDiscountAmount(product, original);
  return {
    type: product.discount_type === 'percent' ? 'percent' : 'amount',
    value,
    original_price: original,
    discounted_price: Math.max(0, Math.round((original - reduction) * 100) / 100),
  };
}

export function serializePromoProduct(product: PromoProductRow, restaurantId: number) {
  return {
    id: Number(product.id),
    name: product.name,
    image_full_url: publicFoodMediaUrl(product.image),
    price: Number(product.price),
    is_available: isPromoProductAvailable(product, restaurantId),
  };
}

type CampaignDiscountConfig = Pick<
  promo_studio_campaigns,
  | 'id'
  | 'restaurant_id'
  | 'menu_food_id'
  | 'promo_scope'
  | 'promo_discount_type'
  | 'promo_discount_value'
>;

export function campaignOwnDiscount(campaign: CampaignDiscountConfig): CampaignDiscount | null {
  if (!campaign.promo_discount_type) return null;
  return {
    campaignId: Number(campaign.id),
    restaurantId: Number(campaign.restaurant_id),
    scope: campaign.promo_scope === 'restaurant' ? 'restaurant' : 'product',
    foodId: campaign.menu_food_id != null ? Number(campaign.menu_food_id) : null,
    type: campaign.promo_discount_type === 'percent' ? 'percent' : 'amount',
    value: Number(campaign.promo_discount_value),
  };
}

/** The winning discount on a product, given the campaign discounts that cover it. */
export function discountOnProduct(
  product: PromoProductRow,
  campaigns: CampaignDiscount[]
): PromoProductDiscount | null {
  const price = Number(product.price) || 0;
  const best = effectiveDiscount(product, price, campaigns);
  if (best.source !== 'campaign') return currentProductDiscount(product);
  return {
    type: best.type === 'percent' ? 'percent' : 'amount',
    value: best.value,
    original_price: price,
    discounted_price: Math.max(0, Math.round((price - best.amount) * 100) / 100),
  };
}

/** The discount a campaign's banner is allowed to advertise. */
export function campaignBannerDiscount(
  campaign: CampaignDiscountConfig,
  product: PromoProductRow,
  campaignDiscountsAllowed: boolean
): PromoProductDiscount | null {
  const own = campaignDiscountsAllowed ? campaignOwnDiscount(campaign) : null;
  if (!own) return currentProductDiscount(product);
  // "20% off everything" describes the campaign, even if this product has a bigger one of its own.
  if (own.scope === 'restaurant') {
    return discountOnProduct({ ...product, discount: 0 as never }, [own]);
  }
  return discountOnProduct(product, [own]);
}

/** Why the configured campaign discount cannot be applied, or null. */
export function campaignDiscountConfigProblem(
  campaign: CampaignDiscountConfig,
  product: PromoProductRow | null,
  campaignDiscountsAllowed: boolean
): string | null {
  const own = campaignOwnDiscount(campaign);
  if (!own) return null;
  if (!campaignDiscountsAllowed) return 'Campaign discounts are not enabled for this restaurant';
  if (!(own.value > 0)) return 'Enter a discount value above 0';
  if (own.type === 'percent' && own.value >= 100) return 'A percentage discount must be below 100';
  if (own.scope === 'restaurant' && own.type !== 'percent') {
    return 'A restaurant-wide discount must be a percentage';
  }
  if (own.scope === 'product' && own.type === 'amount' && product) {
    if (own.value >= Number(product.price)) {
      return 'A fixed discount must be lower than the product price';
    }
  }
  return null;
}

export type DiscountClaim = {
  claimed: boolean;
  percents: number[];
  amounts: number[];
  /** "1+1" style offer, which a product discount can never back. */
  bundle: boolean;
};

const DISCOUNT_WORDS =
  /\b(?:discount(?:ed|s)?|sale|save)\b|(?:%|\d|₪)\s*off\b|הנחה|הנחות|מבצע|חיסכון|חסכו|رعایت|رعایتی|ڈسکاؤنٹ|ڈسکاونٹ|سیل(?![\u0600-\u06FF])|بچت|چھوٹ/i;

const HALF_PRICE = /\bhalf[\s-]*(?:the\s*)?(?:price|off)\b|חצי\s*(?:ה)?מחיר|מחצית\s*(?:ה)?מחיר|(?:آدھی|نصف)\s*قیمت/i;
const BUNDLE_OFFER =
  /\bbuy\s*(?:\d+|one|two)\s*,?\s*get\b|\bbogo\b|\b(?:2|two)\s*for\s*(?:1|one)\b|(?<!\d)1\s*\+\s*1(?!\d)|אחד\s*(?:\+|ועוד)\s*אחד|ایک\s*کے\s*ساتھ\s*ایک/i;

function normalizeDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٪|(?<=\d\s*)(?:per\s?cent|pct)\b|(?<=\d\s*)(?:אחוזים|אחוז|فیصد)/gi, '%')
    .replace(/٫/g, '.');
}

/** Finds discount wording in banner text ("20% off", "₪10 הנחה", "رعایت"). */
export function detectDiscountClaim(texts: Array<string | null | undefined>): DiscountClaim {
  const text = normalizeDigits(texts.filter(Boolean).join(' \n '));
  const halfPrice = HALF_PRICE.test(text);
  const bundle = BUNDLE_OFFER.test(text);
  const hasWord = halfPrice || bundle || DISCOUNT_WORDS.test(text);
  const num = '(\\d+(?:\\.\\d+)?)';
  const percents = [...text.matchAll(new RegExp(`${num}\\s*%|%\\s*${num}`, 'g'))]
    .map((m) => Number(m[1] ?? m[2]))
    // "100% beef" is a quality statement unless discount wording is present.
    .filter((n) => hasWord || n < 100);
  if (halfPrice) percents.push(50);
  const currency = '(?:₪|ILS|NIS|ש["״]?ח|שקל(?:ים)?|شیکل)';
  const amounts = [
    ...text.matchAll(new RegExp(`${currency}\\s*${num}|${num}\\s*${currency}`, 'gi')),
    ...text.matchAll(new RegExp(`${num}\\s*off\\b`, 'gi')), // "25 off" without a unit
  ].map((m) => Number(m[1] ?? m[2]));
  return { claimed: hasWord || percents.length > 0, percents, amounts, bundle };
}

type ClaimSource = Pick<
  promo_studio_campaigns,
  'headline' | 'supporting_text' | 'footer_text' | 'banner_source' | 'banner_mentions_discount'
>;

export function campaignDiscountClaim(
  campaign: ClaimSource,
  discount: PromoProductDiscount | null
): DiscountClaim {
  const claim = detectDiscountClaim([
    campaign.headline,
    campaign.supporting_text,
    campaign.footer_text,
  ]);
  return {
    ...claim,
    claimed:
      claim.claimed ||
      (campaign.banner_source === 'upload' && campaign.banner_mentions_discount) ||
      // "Now only ₪40" advertises the discount when ₪40 is the discounted price.
      (discount != null && claim.amounts.includes(discount.discounted_price)),
  };
}

/** Reason the advertised discount is not backed by the product, or null when it is. */
export function discountClaimProblem(
  claim: DiscountClaim,
  discount: PromoProductDiscount | null
): string | null {
  if (!claim.claimed) return null;
  if (!discount) {
    return 'The banner advertises a discount, but the selected product has no active discount';
  }
  if (claim.bundle) {
    return 'The banner advertises a multi-buy offer, which the product discount does not provide';
  }
  if (claim.percents.some((p) => discount.type !== 'percent' || p !== discount.value)) {
    return `The advertised percentage does not match the product discount (${formatDiscount(discount)})`;
  }
  // Prices next to a discount word are fine when they are the real before/after price.
  const allowed = [discount.original_price, discount.discounted_price];
  allowed.push(
    discount.type === 'amount'
      ? discount.value
      : Math.round((discount.original_price - discount.discounted_price) * 100) / 100
  );
  if (claim.amounts.some((a) => !allowed.includes(a))) {
    return `The advertised amount does not match the product discount (${formatDiscount(discount)})`;
  }
  return null;
}

function formatDiscount(d: PromoProductDiscount): string {
  return d.type === 'percent' ? `${d.value}%` : `₪${d.value}`;
}

export type CampaignDiscountStatus = 'none' | 'valid' | 'stale';

/**
 * Compares the discount approved with the banner to the live product discount. The text is checked
 * again because a price change alone can falsify "Save ₪10" or "Now ₪40".
 * `stale` banners are withheld from customers until the values match again.
 */
export function campaignDiscountStatus(
  campaign: Pick<
    promo_studio_campaigns,
    | 'claimed_discount_type'
    | 'claimed_discount_value'
    | 'headline'
    | 'supporting_text'
    | 'footer_text'
  >,
  discount: PromoProductDiscount | null
): CampaignDiscountStatus {
  if (!campaign.claimed_discount_type) return 'none';
  const claim = detectDiscountClaim([
    campaign.headline,
    campaign.supporting_text,
    campaign.footer_text,
  ]);
  return discount &&
    discountClaimProblem({ ...claim, claimed: true }, discount) === null &&
    discount.type === campaign.claimed_discount_type &&
    discount.value === Number(campaign.claimed_discount_value)
    ? 'valid'
    : 'stale';
}

/** Why the campaign's product cannot be promoted, or null when it can. */
export function campaignProductProblem(
  campaign: Pick<promo_studio_campaigns, 'menu_food_id' | 'restaurant_id'>,
  product: PromoProductRow | null
): string | null {
  if (campaign.menu_food_id == null) return 'Select a menu product for this campaign';
  if (!product) return 'The selected product was removed from the menu; choose another product';
  if (!isPromoProductAvailable(product, Number(campaign.restaurant_id))) {
    return 'The selected product is no longer available; choose another product';
  }
  return null;
}

/** Submission gate, run before any credit is reserved. Returns the discount snapshot to store. */
export function validateCampaignProduct(
  campaign: promo_studio_campaigns,
  product: PromoProductRow | null,
  campaignDiscountsAllowed = false
): Pick<promo_studio_campaigns, 'claimed_discount_type'> & { claimed_discount_value: number | null } {
  const productProblem = campaignProductProblem(campaign, product);
  if (productProblem || !product) {
    throw new PromoStudioCampaignError('INVALID_INPUT', productProblem ?? 'Product not found');
  }
  const configProblem = campaignDiscountConfigProblem(campaign, product, campaignDiscountsAllowed);
  if (configProblem) throw new PromoStudioCampaignError('INVALID_INPUT', configProblem);
  const discount = campaignBannerDiscount(campaign, product, campaignDiscountsAllowed);
  const claim = campaignDiscountClaim(campaign, discount);
  const problem = discountClaimProblem(claim, discount);
  if (problem) throw new PromoStudioCampaignError('INVALID_INPUT', problem);
  return claim.claimed && discount
    ? { claimed_discount_type: discount.type, claimed_discount_value: discount.value }
    : { claimed_discount_type: null, claimed_discount_value: null };
}
