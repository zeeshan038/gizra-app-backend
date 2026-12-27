import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import type { PlaceOrderInput } from '../../schemas/consumer/Order';
import {
  getBusinessSetting,
  getBusinessSettingFlag,
  getBusinessSettingNumber,
  parseJsonSetting,
} from '../../utils/consumer/businessSettings';
import { resolveTieredDeliveryPricing } from '../../utils/delivery/resolveDeliveryPricing';
import { computeTieredDeliveryFee } from '../../utils/delivery/tieredDeliveryFee';
import { calculateCouponDiscount, validateCouponForUser } from '../../utils/consumer/couponHelpers';
import { getCustomerFirstOrderReferralDiscount } from '../../utils/consumer/referralHelpers';
import {
  computeAvailableBalanceMilli,
  toMilli,
} from '../../utils/customerWallet/customerWalletService';
import { CustomerWalletError } from '../../utils/customerWallet/errors';
import { ledgerIdempotencyKey } from '../../utils/customerWallet/constants';
import { createWalletTransaction } from '../../utils/consumer/walletTransactions';
import {
  assertPaidCheckoutPayment,
  CheckoutPaymentError,
  findPaidUnusedCheckoutPayment,
  getStoredCheckoutPayload,
} from '../../utils/payment/checkoutPayment';
import { findPaymentRequestById } from '../../utils/payment/paymentRequestRepository';
import {
  CHECKOUT_PRICING_SNAPSHOT_VERSION,
  readCheckoutPricingSnapshot,
  snapshotLineToOrderDetail,
  type CheckoutPricingSnapshot,
  type CheckoutSnapshotLine,
} from '../../utils/payment/checkoutPricingSnapshot';
import {
  computeAvailabilityForRestaurant,
  getDefaultRestaurantTimeZone,
  loadWeeklySchedulesByRestaurantId,
} from '../../utils/consumer/restaurantAvailability';
import {
  assertInstantOrderAllowed,
  assertScheduleAtAllowed,
  loadRestaurantConfigForSchedule,
  ScheduleOrderValidationError,
} from '../../utils/consumer/scheduleOrder';
import {
  foodSellingTimeErrorMessage,
  resolveFoodSellingTime,
} from '../../utils/consumer/foodSellingTime';
import { isMarketplaceDeliveryPreorder } from '../../utils/order/marketplacePreorder';
import { sanitizeOrderNoteForPlacement } from '../../utils/order/orderNoteDelivery';
import {
  FoodStockInsufficientError,
  foodStockErrorMessage,
  incrementFoodSellCountsForOrder,
  resolveFoodStockSnapshot,
} from '../../utils/consumer/foodStock';
import {
  loadLegacyVariationsByFoodIds,
  parseStoredVariationsJson,
  resolveRawVariations,
} from '../../utils/consumer/legacyFoodVariations';
import {
  effectiveDiscount,
  loadCampaignDiscounts,
  productDiscountAmount,
} from '../../utils/pricing/promoDiscount';
export { productDiscountAmount };
import { legacyPaidCheckoutUnitPrice } from '../../utils/consumer/legacyPaidCheckoutPricing';
import { unmatchedVariationLabels } from '../../utils/consumer/variationPricing';
import {
  DELIVERY_DISTANCE_TIME_RESTRICTED_CODE,
  evaluateDeliveryDistanceTimeRestriction,
} from '../../utils/delivery/deliveryDistanceTimeRestriction';
import {
  EMERGENCY_SERVICE_PAUSED_CODE,
  evaluateEmergencyServicePause,
} from '../../utils/delivery/emergencyServicePause';
import { resolveDeliveryDistanceKm } from '../../utils/delivery/deliveryDistanceKm';
import { getZoneDeliveryDistanceConfig } from '../../utils/delivery/zoneDeliveryDistanceConfig';
import { isDeliveryDistanceUnavailableError } from '../../utils/delivery/deliveryDistanceError';
import { parseRestaurantCoordinates } from '../../utils/consumer/restaurantDiscoverHelpers';
import {
  mergeCartLineVariations,
  resolveCheckoutServerUnitBase,
} from '../../utils/consumer/checkoutFoodUnitPrice';
import { markAbandonedCartRecovered } from '../../utils/analytics/abandonedCart';
import {
  flattenComboSelectionsForKitchen,
  parseComboDefinition,
  parseComboSelections,
  validateComboSelections,
} from '../../utils/consumer/comboDefinition';
import {
  enrichVariationSelectionsForKitchen,
  formatKitchenModifierName,
  normalizeAddOnPlacements,
  normalizePizzaPlacement,
} from '../../utils/order/pizzaPlacement';


function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}


function clientQuotedDeliveryFee(payload: PlaceOrderInput): number | null {
  const raw = payload.delivery_fee ?? payload.delivery_charge;
  if (raw == null || !Number.isFinite(Number(raw))) return null;
  return roundMoney(Math.max(0, Number(raw)));
}

/** Full amount the customer pays (checkout total — not food-only). */
function clientQuotedGrandTotal(payload: PlaceOrderInput): number | null {
  const raw = payload.order_amount;
  if (raw == null || !Number.isFinite(Number(raw))) return null;
  const val = Number(raw);
  return val > 0 ? roundMoney(val) : null;
}

function clientQuotedTax(payload: PlaceOrderInput): number | null {
  const raw = payload.total_tax_amount;
  if (raw == null || !Number.isFinite(Number(raw))) return null;
  return roundMoney(Math.max(0, Number(raw)));
}

const PRICE_TOLERANCE = 0.05;

function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** Add-on totals from DB (legacy Helpers::calculate_addon_price). */
async function calculateAddonPrice(
  addOnIds: number[],
  addOnQtys: number[],
  addOnPlacements?: unknown[]
) {
  if (!addOnIds.length) {
    return { total_add_on_price: 0, addons: [] as unknown[] };
  }
  const placements = normalizeAddOnPlacements(addOnIds, addOnPlacements);
  const addons = await prisma.add_ons.findMany({
    where: { id: { in: addOnIds.map((id) => BigInt(id)) }, status: true },
  });
  let total = 0;
  const details: unknown[] = [];
  for (let i = 0; i < addOnIds.length; i++) {
    const addon = addons.find((a) => Number(a.id) === addOnIds[i]);
    // The app sends quantities; a negative or fractional one must never lower the price.
    const qty = Math.floor(Number(addOnQtys[i] ?? 1));
    if (!addon || !(qty > 0)) continue;
    const line = Number(addon.price) * qty;
    total += line;
    const placement = placements[i];
    details.push({
      id: Number(addon.id),
      name: formatKitchenModifierName(addon.name, placement),
      price: Number(addon.price),
      quantity: qty,
      pizza_placement: normalizePizzaPlacement(placement),
      external_pos_id:
        addon.external_pos_id != null && String(addon.external_pos_id).trim()
          ? String(addon.external_pos_id).trim()
          : null,
    });
  }
  return { total_add_on_price: roundMoney(total), addons: details };
}

export type PlaceOrderPricing = {
  /** Food + variations only (before add-ons). */
  items_price: number;
  /** Sum of add-on lines across the cart. */
  addon_cost: number;
  /** Food + add-ons after product/coupon discounts (before tax & delivery). */
  subtotal: number;
  /** Amount VAT is calculated on (same as subtotal when discounts are applied). */
  taxable_base: number;
  restaurant_discount_amount: number;
  coupon_discount_amount: number;
  ref_bonus_amount: number;
  total_tax_amount: number;
  tax_added_to_total: number;
  tax_status: 'included' | 'excluded';
  delivery_charge: number;
  additional_charge: number;
  extra_packaging_amount: number;
  dm_tips: number;
  order_amount: number;
  /** Restaurant VAT/GST % (`restaurants.tax`). */
  tax_percentage: number;
  tax_included: boolean;
};

/** Customer pay total from pricing lines (subtotal + VAT added + delivery + fees). */
export function computeGrandOrderTotal(params: {
  subtotal: number;
  taxAddedToTotal: number;
  deliveryCharge: number;
  additionalCharge: number;
  extraPackaging: number;
  dmTips: number;
}): number {
  return roundMoney(
    params.subtotal +
      params.taxAddedToTotal +
      params.deliveryCharge +
      params.additionalCharge +
      params.extraPackaging +
      params.dmTips
  );
}

function buildPlaceOrderPricing(params: {
  itemsPrice: number;
  addonCost: number;
  totalPrice: number;
  taxableBase: number;
  restaurantDiscountAmount: number;
  couponDiscountAmount: number;
  refBonusAmount: number;
  taxResult: ReturnType<typeof orderLevelTax>;
  taxPercent: number;
  taxIncluded: boolean;
  deliveryCharge: number;
  additionalCharge: number;
  extraPackaging: number;
  dmTips: number;
  orderAmount: number;
}): PlaceOrderPricing {
  return {
    items_price: params.itemsPrice,
    addon_cost: params.addonCost,
    subtotal: params.totalPrice,
    taxable_base: params.taxableBase,
    restaurant_discount_amount: params.restaurantDiscountAmount,
    coupon_discount_amount: params.couponDiscountAmount,
    ref_bonus_amount: params.refBonusAmount,
    total_tax_amount: params.taxResult.total_tax_amount,
    /** VAT added on checkout when tax_status is excluded; 0 when prices already include VAT. */
    tax_added_to_total: params.taxResult.tax_to_add,
    tax_status: params.taxResult.tax_status,
    tax_percentage: params.taxPercent,
    tax_included: params.taxIncluded,
    delivery_charge: params.deliveryCharge,
    additional_charge: params.additionalCharge,
    extra_packaging_amount: params.extraPackaging,
    dm_tips: params.dmTips,
    order_amount: params.orderAmount,
  };
}

function orderLevelTax(
  taxableAmount: number,
  taxPercent: number,
  taxIncluded: boolean
): { total_tax_amount: number; tax_to_add: number; tax_status: 'included' | 'excluded' } {
  if (taxPercent <= 0) {
    return { total_tax_amount: 0, tax_to_add: 0, tax_status: taxIncluded ? 'included' : 'excluded' };
  }
  if (taxIncluded) {
    const total_tax_amount = roundMoney((taxableAmount * taxPercent) / (100 + taxPercent));
    return { total_tax_amount, tax_to_add: 0, tax_status: 'included' };
  }
  const total_tax_amount = roundMoney((taxableAmount * taxPercent) / 100);
  return { total_tax_amount, tax_to_add: total_tax_amount, tax_status: 'excluded' };
}

/** VAT on food + add-ons after discounts (PHP `product_tax` on order subtotal). */
function computeOrderTax(params: {
  itemsPrice: number;
  addonCost: number;
  restaurantDiscount: number;
  couponDiscount: number;
  refBonusAmount?: number;
  taxPercent: number;
  taxIncluded: boolean;
}): { taxableBase: number; taxResult: ReturnType<typeof orderLevelTax> } {
  const taxableBase = roundMoney(
    Math.max(
      0,
      params.itemsPrice +
        params.addonCost -
        params.restaurantDiscount -
        params.couponDiscount -
        (params.refBonusAmount ?? 0)
    )
  );
  return {
    taxableBase,
    taxResult: orderLevelTax(taxableBase, params.taxPercent, params.taxIncluded),
  };
}

function lineTaxAmount(params: {
  unitFood: number;
  discountOnFood: number;
  addonPerUnit: number;
  taxPercent: number;
  taxIncluded: boolean;
}): number {
  const taxablePerUnit = roundMoney(
    Math.max(0, params.unitFood - params.discountOnFood + params.addonPerUnit)
  );
  if (params.taxPercent <= 0) return 0;
  if (params.taxIncluded) {
    return roundMoney((taxablePerUnit * params.taxPercent) / (100 + params.taxPercent));
  }
  return roundMoney((taxablePerUnit * params.taxPercent) / 100);
}

async function getCouponDiscount(params: {
  couponCode?: string;
  userId: number;
  restaurantId: number;
  orderSubtotal: number;
}): Promise<{
  coupon: Awaited<ReturnType<typeof prisma.coupons.findFirst>> | null;
  discount: number;
  error?: string;
}> {
  if (!params.couponCode?.trim()) {
    return { coupon: null, discount: 0 };
  }

  const coupon = await prisma.coupons.findFirst({
    where: { code: params.couponCode.trim(), status: true },
  });
  if (!coupon) {
    return { coupon: null, discount: 0, error: 'Invalid coupon code' };
  }

  if (Number(coupon.min_purchase) > 0 && params.orderSubtotal < Number(coupon.min_purchase)) {
    return { coupon: null, discount: 0, error: 'Minimum purchase not met for coupon' };
  }

  const check = await validateCouponForUser(coupon, params.userId, params.restaurantId);
  if (!('ok' in check)) {
    return { coupon: null, discount: 0, error: check.message };
  }

  return {
    coupon,
    discount: roundMoney(calculateCouponDiscount(coupon, params.orderSubtotal)),
  };
}

async function calculateDeliveryFee(params: {
  orderType: string;
  distance: number;
  restaurant: {
    zone_id: unknown;
    free_delivery: boolean;
    self_delivery_system: boolean;
    minimum_shipping_charge: unknown;
    base_distance_km?: unknown;
    per_km_shipping_charge: number | null;
    maximum_shipping_charge: number | null;
  };
  latitude?: string;
  longitude?: string;
}): Promise<{
  delivery_charge: number;
  original_delivery_charge: number;
  max_cod_order_amount: number;
  error?: string;
}> {
  if (params.orderType === 'take_away' || params.orderType === 'dine_in') {
    return { delivery_charge: 0, original_delivery_charge: 0, max_cod_order_amount: 0 };
  }

  const { pricing, max_cod_order_amount: maxCod } = await resolveTieredDeliveryPricing(
    {
      zone_id: params.restaurant.zone_id,
      self_delivery_system: params.restaurant.self_delivery_system,
      minimum_shipping_charge: params.restaurant.minimum_shipping_charge,
      base_distance_km: params.restaurant.base_distance_km,
      per_km_shipping_charge: params.restaurant.per_km_shipping_charge,
      maximum_shipping_charge: params.restaurant.maximum_shipping_charge,
    },
    { latitude: params.latitude, longitude: params.longitude }
  );

  const breakdown = computeTieredDeliveryFee(params.distance, pricing);
  let original = breakdown.delivery_fee;
  let delivery = breakdown.delivery_fee;

  if (params.restaurant.free_delivery) {
    return {
      delivery_charge: 0,
      original_delivery_charge: roundMoney(original),
      max_cod_order_amount: maxCod,
    };
  }

  return {
    delivery_charge: roundMoney(delivery),
    original_delivery_charge: roundMoney(original),
    max_cod_order_amount: maxCod,
  };
}

async function resolveAdditionalCharge(): Promise<number> {
  const enabled = await getBusinessSettingFlag('additional_charge_status');
  if (!enabled) return 0;
  return getBusinessSettingNumber('additional_charge', 0);
}

async function resolveDmTips(requested: number | undefined): Promise<number> {
  const enabled = await getBusinessSettingFlag('dm_tips_status');
  if (!enabled) return 0;
  return roundMoney(Math.max(0, requested ?? 0));
}

async function applyFreeDeliveryRules(params: {
  productSubtotal: number;
  couponDiscount: number;
  restaurantDiscount: number;
  distance: number;
  restaurant: { free_delivery: boolean; self_delivery_system: boolean; free_delivery_distance: string | null };
}): Promise<{ delivery_charge: number; free_delivery_by: string | null }> {
  let freeBy: string | null = null;
  let charge: number | null = null;

  const freeOver = await getBusinessSettingNumber('free_delivery_over', 0);
  if (freeOver > 0) {
    const sub =
      params.productSubtotal - params.couponDiscount - params.restaurantDiscount;
    if (sub >= freeOver) {
      charge = 0;
      freeBy = 'admin';
    }
  }

  const freeDistance = await getBusinessSettingNumber('free_delivery_distance', 0);
  if (
    freeDistance > 0 &&
    params.restaurant.self_delivery_system === false &&
    params.distance <= freeDistance
  ) {
    charge = 0;
    freeBy = 'admin';
  }

  if (params.restaurant.free_delivery) {
    charge = 0;
    freeBy = 'vendor';
  }

  const restFreeDist = Number(params.restaurant.free_delivery_distance);
  if (
    params.restaurant.self_delivery_system &&
    Number.isFinite(restFreeDist) &&
    restFreeDist > 0 &&
    params.distance <= restFreeDist
  ) {
    charge = 0;
    freeBy = 'vendor';
  }

  return { delivery_charge: charge ?? -1, free_delivery_by: freeBy };
}

async function isTaxIncluded(): Promise<boolean> {
  return getBusinessSettingFlag('tax_included');
}

async function getPaymentSettings() {
  const digital = parseJsonSetting<{ status?: number }>(
    await getBusinessSetting('digital_payment'),
    {}
  );
  const cod = parseJsonSetting<{ status?: number }>(
    await getBusinessSetting('cash_on_delivery'),
    { status: 1 }
  );
  return {
    digitalEnabled: digital.status !== 0,
    codEnabled: cod.status !== 0,
    walletEnabled: await getBusinessSettingFlag('wallet_status'),
    guestCheckoutEnabled: await getBusinessSettingFlag('guest_checkout_status'),
    homeDeliveryEnabled: await getBusinessSettingFlag('home_delivery'),
    takeAwayEnabled: await getBusinessSettingFlag('take_away'),
  };
}


type CartLineInput = {
  item_id: number;
  item_type?: string;
  price?: number;
  quantity: number;
  add_on_ids?: number[];
  add_on_qtys?: number[];
  add_on_placements?: unknown[];
  variations?: unknown[];
  variation_options?: unknown[];
  combo_selections?: unknown[];
};

type ResolvedCartLine = CartLineInput & {
  cart_id?: bigint;
};

function parseJsonField<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function normalizeCartRow(row: {
  id: bigint;
  item_id: unknown;
  item_type: string;
  price: number;
  quantity: bigint;
  add_on_ids: string | null;
  add_on_qtys: string | null;
  add_on_placements?: string | null;
  variations: string | null;
  variation_options: string | null;
  combo_selections?: string | null;
}): ResolvedCartLine {
  return {
    cart_id: row.id,
    item_id: Number(row.item_id),
    item_type: row.item_type,
    price: Number(row.price),
    quantity: Number(row.quantity),
    add_on_ids: parseJsonField<number[]>(row.add_on_ids, []),
    add_on_qtys: parseJsonField<number[]>(row.add_on_qtys, []),
    add_on_placements: parseJsonField<unknown[]>(row.add_on_placements ?? null, []),
    variations: parseJsonField<unknown[]>(row.variations, []),
    variation_options: parseJsonField<unknown[]>(row.variation_options, []),
    combo_selections: parseJsonField<unknown[]>(row.combo_selections ?? null, []),
  };
}

function mergeInlineCartSources(
  inlineCart?: CartLineInput[],
  inlineItems?: CartLineInput[]
): CartLineInput[] | undefined {
  const primary = inlineCart?.length ? inlineCart : inlineItems?.length ? inlineItems : undefined;
  if (!primary?.length) return undefined;
  if (!inlineCart?.length || !inlineItems?.length) return primary;
  if (inlineCart.length !== inlineItems.length) return primary;
  for (let i = 0; i < inlineCart.length; i++) {
    if (
      Number(inlineCart[i].item_id) !== Number(inlineItems[i].item_id) ||
      Number(inlineCart[i].quantity) !== Number(inlineItems[i].quantity)
    ) {
      return primary;
    }
  }
  return inlineCart;
}

async function resolveCartLines(params: {
  userId: number;
  isGuest: boolean;
  isBuyNow: boolean;
  cartId?: number;
  inlineCart?: CartLineInput[];
  inlineItems?: CartLineInput[];
  /** Quote preview: prefer request body lines over stale DB cart. */
  preferInlineLines?: boolean;
}): Promise<ResolvedCartLine[]> {
  const { userId, isGuest, isBuyNow, cartId, inlineCart, inlineItems, preferInlineLines } = params;

  const inlineLines = mergeInlineCartSources(inlineCart, inlineItems);

  if (preferInlineLines && inlineLines?.length) {
    return inlineLines.map((line) => ({
      ...line,
      quantity: Number(line.quantity),
      item_id: Number(line.item_id),
    }));
  }

  if (isBuyNow) {
    const cartLines = inlineLines ?? [];
    const altLines =
      inlineCart?.length && inlineItems?.length && inlineCart !== inlineItems
        ? inlineItems
        : undefined;
    if (!cartLines.length) {
      throw new Error('EMPTY_ORDER');
    }
    return cartLines.map((line, index) => {
      const alt = altLines?.[index];
      const price =
        line.price != null && Number(line.price) > 0
          ? Number(line.price)
          : alt?.price != null && Number(alt.price) > 0
            ? Number(alt.price)
            : line.price;
      return {
        ...line,
        ...(price != null ? { price } : {}),
        quantity: Number(line.quantity),
        item_id: Number(line.item_id),
      };
    });
  }

  const dbCarts = await prisma.carts.findMany({
    where: {
      user_id: userId,
      is_guest: isGuest,
      ...(cartId ? { id: BigInt(cartId) } : {}),
    },
  });

  if (!dbCarts.length) {
    if (inlineItems?.length) {
      return inlineItems.map((line) => ({
        ...line,
        quantity: Number(line.quantity),
        item_id: Number(line.item_id),
      }));
    }
    throw new Error('EMPTY_ORDER');
  }

  return dbCarts.map(normalizeCartRow);
}

export async function clearCartAfterOrder(params: {
  userId: number;
  isGuest: boolean;
  isBuyNow: boolean;
  cartIds: bigint[];
}) {
  if (params.isBuyNow) return;
  if (params.cartIds.length) {
    await prisma.carts.deleteMany({
      where: { id: { in: params.cartIds } },
    });
    return;
  }
  await prisma.carts.deleteMany({
    where: { user_id: params.userId, is_guest: params.isGuest },
  });
}


type DeliveryAddressPayload = {
  contact_person_name?: string;
  contact_person_number?: string;
  contact_person_email?: string;
  address_type?: string;
  address?: string;
  floor?: string;
  road?: string;
  house?: string;
  longitude?: string | number;
  latitude?: string | number;
};

async function resolveDeliveryDestinationLatLng(params: {
  userId: number;
  deliveryAddressId?: number;
  latitude?: string | number;
  longitude?: string | number;
}): Promise<{ lat: number; lng: number }> {
  if (params.deliveryAddressId) {
    const saved = await prisma.customer_addresses.findFirst({
      where: {
        id: BigInt(params.deliveryAddressId),
        user_id: params.userId,
      },
    });
    if (!saved) {
      throw new Error('ADDRESS_NOT_FOUND');
    }
    const lat = Number(saved.latitude);
    const lng = Number(saved.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new PlaceOrderError('Invalid coordinates on saved address', 400, 'address');
    }
    return { lat, lng };
  }
  if (params.latitude == null || params.longitude == null) {
    throw new PlaceOrderError('Delivery address is required', 400, 'address');
  }
  const lat = Number(params.latitude);
  const lng = Number(params.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new PlaceOrderError('Invalid delivery coordinates', 400, 'address');
  }
  return { lat, lng };
}

async function buildDeliveryAddressSnapshot(params: {
  userId: number;
  user?: { f_name?: string | null; l_name?: string | null; phone?: string | null; email?: string | null };
  deliveryAddressId?: number;
  inline?: DeliveryAddressPayload;
}): Promise<{ json: string | null; delivery_address_id: number | null }> {
  if (params.deliveryAddressId) {
    const saved = await prisma.customer_addresses.findFirst({
      where: {
        id: BigInt(params.deliveryAddressId),
        user_id: params.userId,
      },
    });
    if (!saved) {
      throw new Error('ADDRESS_NOT_FOUND');
    }
    const snapshot = {
      contact_person_name: saved.contact_person_name ?? '',
      contact_person_number: saved.contact_person_number,
      contact_person_email: params.user?.email ?? '',
      address_type: saved.address_type,
      address: saved.address,
      floor: saved.floor,
      road: saved.road,
      house: saved.house,
      longitude: saved.longitude,
      latitude: saved.latitude,
    };
    return {
      json: JSON.stringify(snapshot),
      delivery_address_id: params.deliveryAddressId,
    };
  }

  if (!params.inline?.address || params.inline.latitude == null || params.inline.longitude == null) {
    return { json: null, delivery_address_id: null };
  }

  const snapshot = {
    contact_person_name:
      params.inline.contact_person_name ??
      [params.user?.f_name, params.user?.l_name].filter(Boolean).join(' ') ??
      '',
    contact_person_number:
      params.inline.contact_person_number ?? params.user?.phone ?? '',
    contact_person_email: params.inline.contact_person_email ?? params.user?.email ?? '',
    address_type: params.inline.address_type ?? 'Delivery',
    address: params.inline.address,
    floor: params.inline.floor ?? '',
    road: params.inline.road ?? '',
    house: params.inline.house ?? '',
    longitude: String(params.inline.longitude),
    latitude: String(params.inline.latitude),
  };

  return { json: JSON.stringify(snapshot), delivery_address_id: null };
}

export class PlaceOrderError extends Error {
  public readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    public statusCode = 400,
    public code = 'order_error',
    details?: Record<string, unknown>
  ) {
    super(message);
    this.details = details;
  }
}

export function placeOrderErrorToJsonBody(e: PlaceOrderError): Record<string, unknown> {
  const body: Record<string, unknown> = {
    status: false,
    msg: e.message,
  };
  if (e.code && e.code !== 'order_error') {
    body.code = e.code;
  }
  if (e.details) {
    for (const [k, v] of Object.entries(e.details)) {
      body[k] = v;
    }
  }
  return body;
}

/** Prices the cart from the database. The app's prices, tax and totals are never used. */
async function calculateCheckoutPricing(params: {
  payload: PlaceOrderInput;
  userId: number;
  isGuest: boolean;
  restaurant: NonNullable<Awaited<ReturnType<typeof prisma.restaurants.findUnique>>>;
  sellingTz: string;
  dryRun: boolean;
  /** Card payment started before pricing snapshots existed; see legacyPaidCheckoutPricing.ts. */
  legacyPaidCheckout: boolean;
}): Promise<CheckoutPricingSnapshot & { max_cod_order_amount: number }> {
  const { payload, userId, isGuest, restaurant, sellingTz, dryRun, legacyPaidCheckout } = params;

  const cartLines = await resolveCartLines({
    userId,
    isGuest,
    isBuyNow: payload.is_buy_now ?? false,
    cartId: payload.cart_id,
    inlineCart: payload.cart,
    inlineItems: payload.items,
    preferInlineLines: dryRun && Boolean(payload.cart?.length || payload.items?.length),
  });

  let productPrice = 0;
  let totalAddonPrice = 0;
  let restaurantDiscountAmount = 0;
  const lines: CheckoutSnapshotLine[] = [];
  const taxIncluded = await isTaxIncluded();
  const taxPercent = Number(restaurant.tax) || 0;

  const cartFoodIds = [...new Set(cartLines.map((line) => Number(line.item_id)))];
  const foodRows = cartFoodIds.length
    ? await prisma.food.findMany({
        where: { id: { in: cartFoodIds.map((id) => BigInt(id)) }, status: true },
      })
    : [];
  const foodById = new Map(foodRows.map((row) => [Number(row.id), row]));
  // Older products keep their variations in separate tables instead of `food.variations`.
  const legacyVariationsByFoodId = legacyPaidCheckout
    ? new Map<number, unknown[]>()
    : await loadLegacyVariationsByFoodIds(
        foodRows
          .filter((row) => !parseStoredVariationsJson(row.variations).length)
          .map((row) => Number(row.id))
      );
  const orderAt = payload.schedule_at ? new Date(payload.schedule_at) : new Date();
  // As of now, also for scheduled orders. A payment started before snapshots had no campaigns.
  const campaignDiscounts = legacyPaidCheckout
    ? []
    : await loadCampaignDiscounts([payload.restaurant_id]);

  const qtyNeededByFood = new Map<number, number>();
  for (const line of cartLines) {
    const foodId = Number(line.item_id);
    if (!Number.isFinite(foodId) || foodId <= 0) continue;
    qtyNeededByFood.set(foodId, (qtyNeededByFood.get(foodId) ?? 0) + line.quantity);
  }
  for (const [foodId, qtyNeeded] of qtyNeededByFood) {
    const food = foodById.get(foodId);
    if (!food) continue;
    const stock = resolveFoodStockSnapshot(food);
    if (stock.stock_type === 'limited' && qtyNeeded > (stock.current_stock ?? 0)) {
      throw new PlaceOrderError(
        foodStockErrorMessage(food, qtyNeeded, stock.current_stock ?? 0),
        406,
        'food_stock'
      );
    }
  }

  for (const line of cartLines) {
    const food = foodById.get(Number(line.item_id));
    if (!food) {
      throw new PlaceOrderError('Product unavailable', 404, 'food');
    }
    const sellingSnap = resolveFoodSellingTime(
      food.available_time_starts,
      food.available_time_ends,
      orderAt,
      sellingTz
    );
    if (!sellingSnap.is_available_now) {
      throw new PlaceOrderError(
        foodSellingTimeErrorMessage(sellingSnap),
        406,
        'food_selling_time'
      );
    }
    if (Number(food.restaurant_id) !== payload.restaurant_id) {
      throw new PlaceOrderError('Order food from a single restaurant', 406, 'restaurant');
    }
    if (
      food.maximum_cart_quantity &&
      line.quantity > Number(food.maximum_cart_quantity)
    ) {
      throw new PlaceOrderError('Maximum cart quantity exceeded', 406, 'quantity');
    }

    const comboDef = parseComboDefinition(
      (food as { combo_definition?: string | null }).combo_definition ?? null
    );
    if (comboDef) {
      const comboCheck = validateComboSelections({
        definition: comboDef,
        selections: line.combo_selections,
        productVariationsJson: food.variations,
      });
      if (!comboCheck.ok) {
        throw new PlaceOrderError(comboCheck.msg, 400, comboCheck.code);
      }
      line.combo_selections = comboCheck.selections;
    }

    const selectedVariations = mergeCartLineVariations(line);
    const addonData = await calculateAddonPrice(
      line.add_on_ids ?? [],
      line.add_on_qtys ?? [],
      line.add_on_placements
    );
    const comboSlots = parseComboSelections(line.combo_selections);
    const variationForStorage = enrichVariationSelectionsForKitchen(
      comboSlots.length
        ? flattenComboSelectionsForKitchen(comboSlots, comboDef)
        : mergeCartLineVariations(line) ?? []
    );
    const addonPerUnit = addonData.total_add_on_price;
    const legacyVariations = legacyVariationsByFoodId.get(Number(food.id));
    // Catalog price only; `line.price` from the app is never used for new checkouts.
    const unitBase = legacyPaidCheckout
      ? legacyPaidCheckoutUnitPrice({
          catalogBasePrice: Number(food.price),
          productVariationsJson: food.variations,
          selectedVariations: selectedVariations ?? [],
          comboSelections: line.combo_selections,
          linePrice: line.price,
          quantity: line.quantity,
          addonPerUnit,
          hasAddonIds: (line.add_on_ids?.length ?? 0) > 0,
        })
      : resolveCheckoutServerUnitBase({
          catalogBasePrice: Number(food.price),
          productVariationsJson: food.variations,
          legacyVariations,
          selectedVariations,
          comboSelections: line.combo_selections,
        });
    if (!comboDef) {
      const unmatched = unmatchedVariationLabels(
        JSON.stringify(resolveRawVariations(food.variations, legacyVariations)),
        selectedVariations
      );
      if (unmatched.length) {
        console.warn('[order-pricing] variation not in catalog, charged without it', {
          food_id: Number(food.id),
          unmatched,
        });
      }
    }
    // The larger of the product and campaign discount; never both.
    const discount = effectiveDiscount(food, unitBase, campaignDiscounts);
    const discountOnFood = discount.amount;
    const lineTax = lineTaxAmount({
      unitFood: unitBase,
      discountOnFood,
      addonPerUnit: addonData.total_add_on_price,
      taxPercent,
      taxIncluded,
    });

    productPrice += unitBase * line.quantity;
    totalAddonPrice += addonData.total_add_on_price * line.quantity;
    restaurantDiscountAmount += discountOnFood * line.quantity;

    lines.push({
      food_id: line.item_id,
      price: roundMoney(unitBase),
      quantity: line.quantity,
      variation: JSON.stringify(variationForStorage),
      add_ons: JSON.stringify(addonData.addons),
      discount_on_food: discountOnFood,
      discount_type: 'discount_on_product',
      discount_source: discount.source,
      promo_campaign_id: discount.campaignId,
      tax_amount: lineTax,
      total_add_on_price: addonData.total_add_on_price,
      food_details: JSON.stringify({
        id: Number(food.id),
        name: food.name,
        price: Number(food.price),
        /** Food + variations per unit at checkout (vendor/POS reads this; not live menu). */
        unit_food_price: roundMoney(unitBase),
        image: food.image,
        restaurant_id: Number(food.restaurant_id),
      }),
    });
  }

  const calculatedSubtotal =
    productPrice + totalAddonPrice - restaurantDiscountAmount;
  const subtotalBeforeCoupon = calculatedSubtotal;

  const baseForMinOrder = productPrice + totalAddonPrice;
  if (Number(restaurant.minimum_order) > baseForMinOrder) {
    throw new PlaceOrderError(
      `Minimum order amount is ${Number(restaurant.minimum_order)}`,
      406,
      'order_amount'
    );
  }

  const couponResult = await getCouponDiscount({
    couponCode: payload.coupon_code,
    userId,
    restaurantId: payload.restaurant_id,
    orderSubtotal: subtotalBeforeCoupon,
  });
  if (couponResult.error) {
    throw new PlaceOrderError(couponResult.error, 403, 'coupon');
  }

  let refBonusAmount = 0;
  if (!isGuest) {
    const referralDiscount = await getCustomerFirstOrderReferralDiscount({
      userId,
      orderSubtotal: roundMoney(subtotalBeforeCoupon - couponResult.discount),
    });
    if (referralDiscount.is_valid) {
      refBonusAmount = referralDiscount.calculated_amount;
    }
  }

  const totalPrice = roundMoney(
    Math.max(0, subtotalBeforeCoupon - couponResult.discount - refBonusAmount)
  );
  const { taxableBase, taxResult } = computeOrderTax({
    itemsPrice: productPrice,
    addonCost: totalAddonPrice,
    restaurantDiscount: restaurantDiscountAmount,
    couponDiscount: couponResult.discount,
    refBonusAmount,
    taxPercent,
    taxIncluded,
  });
  if (legacyPaidCheckout) {
    const quotedTax = clientQuotedTax(payload);
    if (
      quotedTax != null &&
      Math.abs(quotedTax - taxResult.total_tax_amount) <= PRICE_TOLERANCE
    ) {
      taxResult.total_tax_amount = quotedTax;
      taxResult.tax_to_add = taxIncluded ? 0 : quotedTax;
    }
  }

  let distanceKmForOrder = payload.order_type === 'delivery' ? Number(payload.distance) || 0 : 0;

  if (payload.order_type === 'delivery') {
    const dest = await resolveDeliveryDestinationLatLng({
      userId,
      deliveryAddressId: payload.delivery_address_id,
      latitude: payload.latitude,
      longitude: payload.longitude,
    });
    const origin = parseRestaurantCoordinates(restaurant.latitude, restaurant.longitude);
    if (!origin) {
      throw new PlaceOrderError('Restaurant location is not configured', 403, 'restaurant');
    }
    try {
      const distanceConfig = await getZoneDeliveryDistanceConfig(
        restaurant.zone_id != null ? Number(restaurant.zone_id) : null
      );
      const resolved = await resolveDeliveryDistanceKm({
        originLat: origin.latitude,
        originLng: origin.longitude,
        destinationLat: dest.lat,
        destinationLng: dest.lng,
        distanceConfig,
      });
      distanceKmForOrder = resolved.distance_km;
    } catch (err) {
      if (isDeliveryDistanceUnavailableError(err)) {
        throw new PlaceOrderError(err.message, err.statusCode, err.code, {
          retryable: true,
        });
      }
      throw err;
    }

    const timeRestrict = await evaluateDeliveryDistanceTimeRestriction({
      orderType: payload.order_type,
      restaurantId: payload.restaurant_id,
      restaurantLat: restaurant.latitude,
      restaurantLng: restaurant.longitude,
      destinationLat: dest.lat,
      destinationLng: dest.lng,
      restaurantZoneId: restaurant.zone_id != null ? Number(restaurant.zone_id) : null,
      evaluationTime: orderAt,
      precomputedDistanceKm: distanceKmForOrder,
    });
    if (timeRestrict.blocked) {
      throw new PlaceOrderError(timeRestrict.message, 403, DELIVERY_DISTANCE_TIME_RESTRICTED_CODE, {
        description: timeRestrict.description,
        max_distance_km: timeRestrict.max_distance_km,
        restriction_end_time: timeRestrict.restriction_end_time,
        timezone: timeRestrict.timezone,
      });
    }
  }

  let deliveryFee = await calculateDeliveryFee({
    orderType: payload.order_type,
    distance: distanceKmForOrder,
    restaurant,
    latitude: payload.latitude != null ? String(payload.latitude) : undefined,
    longitude: payload.longitude != null ? String(payload.longitude) : undefined,
  });

  if (deliveryFee.error) {
    throw new PlaceOrderError(deliveryFee.error, 403, 'coordinates');
  }

  // Server-authoritative delivery pricing: always apply free-delivery rules.
  // Client delivery_fee / delivery_charge are advisory only (tolerance match for float noise).
  // Manual dispatch fees are set via vendor/admin request-driver body, not this path.
  const freeDelivery = await applyFreeDeliveryRules({
    productSubtotal: productPrice + totalAddonPrice,
    couponDiscount: couponResult.discount + refBonusAmount,
    restaurantDiscount: restaurantDiscountAmount,
    distance: distanceKmForOrder,
    restaurant,
  });
  if (freeDelivery.delivery_charge >= 0) {
    deliveryFee = {
      ...deliveryFee,
      delivery_charge: freeDelivery.delivery_charge,
    };
  }

  const quotedDeliveryFee = clientQuotedDeliveryFee(payload);
  if (
    !dryRun &&
    payload.order_type === 'delivery' &&
    quotedDeliveryFee != null &&
    Math.abs(quotedDeliveryFee - deliveryFee.delivery_charge) > PRICE_TOLERANCE
  ) {
    console.warn(
      '[place-order] ignoring client delivery_fee mismatch',
      `client=${quotedDeliveryFee}`,
      `server=${deliveryFee.delivery_charge}`
    );
  }

  const additionalCharge = await resolveAdditionalCharge();

  let extraPackaging = 0;
  if (payload.extra_packaging_amount && payload.extra_packaging_amount > 0) {
    const config = await prisma.restaurant_configs.findFirst({
      where: { restaurant_id: Number(restaurant.id) },
    });
    if (config?.is_extra_packaging_active) {
      extraPackaging =
        Number(config.extra_packaging_amount) ||
        (legacyPaidCheckout ? payload.extra_packaging_amount : 0);
    }
  }

  const dmTips = await resolveDmTips(payload.dm_tips);

  let orderAmount = computeGrandOrderTotal({
    subtotal: totalPrice,
    taxAddedToTotal: taxResult.tax_to_add,
    deliveryCharge: deliveryFee.delivery_charge,
    additionalCharge,
    extraPackaging,
    dmTips,
  });

  const quotedGrandTotal = clientQuotedGrandTotal(payload);
  if (!dryRun && quotedGrandTotal != null) {
    const difference = Math.abs(quotedGrandTotal - orderAmount);
    if (legacyPaidCheckout) {
      if (difference <= PRICE_TOLERANCE) orderAmount = quotedGrandTotal;
    } else if (difference > PRICE_TOLERANCE) {
      console.warn('[order-pricing] app total differs from server total, server total used', {
        restaurant_id: payload.restaurant_id,
        app: quotedGrandTotal,
        server: orderAmount,
      });
    }
  }

  const pricing = buildPlaceOrderPricing({
    itemsPrice: roundMoney(productPrice),
    addonCost: roundMoney(totalAddonPrice),
    totalPrice,
    taxableBase,
    restaurantDiscountAmount: roundMoney(restaurantDiscountAmount),
    couponDiscountAmount: roundMoney(couponResult.discount),
    refBonusAmount: roundMoney(refBonusAmount),
    taxResult,
    taxPercent,
    taxIncluded,
    deliveryCharge: deliveryFee.delivery_charge,
    additionalCharge,
    extraPackaging,
    dmTips,
    orderAmount,
  });

  return {
    version: CHECKOUT_PRICING_SNAPSHOT_VERSION,
    created_at: new Date().toISOString(),
    restaurant_id: payload.restaurant_id,
    lines,
    cart_ids: cartLines.flatMap((line) => (line.cart_id ? [line.cart_id.toString()] : [])),
    pricing,
    coupon: couponResult.coupon
      ? {
          title: couponResult.coupon.title,
          code: payload.coupon_code ?? null,
          created_by: couponResult.coupon.created_by,
        }
      : null,
    original_delivery_charge: deliveryFee.original_delivery_charge,
    free_delivery_by: freeDelivery.free_delivery_by,
    distance_km: distanceKmForOrder,
    max_cod_order_amount: deliveryFee.max_cod_order_amount,
  };
}

export async function executePlaceOrder(params: {
  payload: PlaceOrderInput;
  userId: number;
  isGuest: boolean;
  user?: { f_name?: string | null; l_name?: string | null; phone?: string | null; email?: string | null; wallet_balance?: unknown };
  /** Compute totals only — used before payment (no order row). */
  dryRun?: boolean;
  /** HYP B1: persist order before gateway; hide from restaurant until payment confirms. */
  fulfillmentHold?: boolean;
  /** Caller-owned transaction for atomic checkout (order row only). */
  dbTx?: Prisma.TransactionClient;
  /** Skip cart clear / payment attach; return `postCommitCart` for caller after commit. */
  deferPostCommitSideEffects?: boolean;
}) {
  let { payload } = params;
  const {
    userId,
    isGuest,
    user,
    dryRun = false,
    fulfillmentHold = false,
    dbTx,
    deferPostCommitSideEffects = false,
  } = params;

  // Guests have no wallet to debit, so this must never reach order creation.
  if (isGuest && payload.payment_method === 'wallet') {
    throw new PlaceOrderError('Login required to pay with wallet', 401, 'payment_method');
  }

  if (payload.payment_request_id) {
    if (payload.payment_method !== 'digital_payment') {
      throw new PlaceOrderError(
        'payment_request_id requires payment_method digital_payment',
        400,
        'payment_method'
      );
    }
    if (isGuest) {
      throw new PlaceOrderError('Login required for prepaid checkout', 401, 'payment_request_id');
    }
  }

  let paidSnapshot: CheckoutPricingSnapshot | null = null;
  let legacyPaidCheckout = false;

  if (!dryRun && payload.payment_request_id && !isGuest) {
    const { resolvePlacePaymentContext, loadOrderForIdempotentPlace } = await import(
      '../../utils/payment/hypPlaceOrderPayment'
    );
    const ctx = await resolvePlacePaymentContext({
      paymentRequestId: payload.payment_request_id,
      userId,
    }).catch((e) => {
      if (e instanceof CheckoutPaymentError) {
        throw new PlaceOrderError(e.message, 403, 'payment_request_id');
      }
      throw e;
    });
    if (ctx.mode === 'linked_order') {
      let existing = await loadOrderForIdempotentPlace(ctx.orderId, userId);
      if (existing) {
        if (existing.order_status === 'pending_payment') {
          const { recoverStuckPaidPendingPaymentOrder } = await import(
            '../../utils/payment/confirmHyperPayPayment'
          );
          await recoverStuckPaidPendingPaymentOrder(ctx.payment.id);
          existing = (await loadOrderForIdempotentPlace(ctx.orderId, userId)) ?? existing;
        }
        if (existing.payment_status === 'paid' && existing.order_status !== 'pending_payment') {
          const orderAmount = Number(existing.order_amount) || 0;
          return {
            order: existing,
            orderAmount,
            subtotal: orderAmount,
            taxAdded: Number(existing.total_tax_amount) || 0,
            delivery_charge: Number(existing.delivery_charge) || 0,
            pricing: buildPlaceOrderPricing({
              itemsPrice: orderAmount,
              addonCost: 0,
              totalPrice: orderAmount,
              taxableBase: orderAmount,
              restaurantDiscountAmount: Number(existing.restaurant_discount_amount) || 0,
              couponDiscountAmount: Number(existing.coupon_discount_amount) || 0,
              refBonusAmount: Number(existing.ref_bonus_amount) || 0,
              taxResult: {
                tax_to_add: Number(existing.total_tax_amount) || 0,
                total_tax_amount: Number(existing.total_tax_amount) || 0,
                tax_status:
                  existing.tax_status === 'included' ? 'included' : ('excluded' as const),
              },
              taxPercent: Number(existing.tax_percentage) || 0,
              taxIncluded: false,
              deliveryCharge: Number(existing.delivery_charge) || 0,
              additionalCharge: Number(existing.additional_charge) || 0,
              extraPackaging: Number(existing.extra_packaging_amount) || 0,
              dmTips: Number(existing.dm_tips) || 0,
              orderAmount,
            }),
          };
        }
      }
    } else if (ctx.mode === 'invalid') {
      throw new PlaceOrderError(ctx.message, 403, 'payment_request_id');
    } else {
      try {
        paidSnapshot = readCheckoutPricingSnapshot(ctx.payment);
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Invalid payment';
        throw new PlaceOrderError(msg, 403, 'payment_request_id');
      }
      legacyPaidCheckout = !paidSnapshot;
      const paidPayload = paidSnapshot ? getStoredCheckoutPayload(ctx.payment) : null;
      if (paidSnapshot && !paidPayload) {
        throw new PlaceOrderError('Paid checkout details are missing', 403, 'payment_request_id');
      }
      if (paidPayload) {
        // The order is what was paid for; only free-text preferences may still change.
        payload = {
          ...paidPayload,
          payment_method: 'digital_payment',
          payment_request_id: payload.payment_request_id,
          order_note: payload.order_note ?? paidPayload.order_note,
          delivery_instruction: payload.delivery_instruction ?? paidPayload.delivery_instruction,
          unavailable_item_note:
            payload.unavailable_item_note ?? paidPayload.unavailable_item_note,
          cutlery: payload.cutlery ?? paidPayload.cutlery,
        };
      }
    }
  }

  if (
    !dryRun &&
    payload.payment_method === 'digital_payment' &&
    !payload.payment_request_id &&
    !isGuest
  ) {
    const paidCheckout = await findPaidUnusedCheckoutPayment(userId);
    if (paidCheckout) {
      throw new PlaceOrderError(
        `Card payment is already completed. Call place order again with payment_request_id "${paidCheckout.id}" (same checkout as payment), or POST /consumer/order/attach-checkout-payment to link an existing unpaid order.`,
        403,
        'payment_request_id'
      );
    }
  }
  const paymentSettings = await getPaymentSettings();

  if (isGuest && !paymentSettings.guestCheckoutEnabled) {
    throw new PlaceOrderError('Guest checkout is not active', 403, 'is_guest');
  }
  if (payload.order_type === 'delivery' && !paymentSettings.homeDeliveryEnabled) {
    throw new PlaceOrderError('Home delivery is disabled', 403, 'home_delivery');
  }
  if (payload.order_type === 'take_away' && !paymentSettings.takeAwayEnabled) {
    throw new PlaceOrderError('Take away is disabled', 403, 'take_away');
  }
  if (payload.payment_method === 'digital_payment' && !paymentSettings.digitalEnabled) {
    throw new PlaceOrderError('Digital payment is not available', 403, 'digital_payment');
  }
  if (payload.payment_method === 'cash_on_delivery' && !paymentSettings.codEnabled) {
    throw new PlaceOrderError('Cash on delivery is not active', 403, 'order_time');
  }
  if (payload.payment_method === 'wallet' && !paymentSettings.walletEnabled) {
    throw new PlaceOrderError('Wallet payment is disabled', 403, 'payment_method');
  }

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(payload.restaurant_id) },
  });
  if (!restaurant || !restaurant.status) {
    throw new PlaceOrderError('Restaurant not found', 403, 'restaurant');
  }

  if (payload.payment_method === 'digital_payment') {
    const { sandboxDigitalPaymentBlockReason } = await import(
      '../../utils/pos/sandbox/partnerSandboxIsolation'
    );
    const sandboxPayBlock = sandboxDigitalPaymentBlockReason(payload.restaurant_id);
    if (sandboxPayBlock) {
      throw new PlaceOrderError(sandboxPayBlock, 403, 'digital_payment');
    }
  }

  const restaurantConfig = await loadRestaurantConfigForSchedule(Number(restaurant.id));
  const sellingTz = await getDefaultRestaurantTimeZone();
  const scheduleRows =
    (await loadWeeklySchedulesByRestaurantId([restaurant.id])).get(restaurant.id.toString()) ?? [];

  if (!payload.schedule_at) {
    const availability = await computeAvailabilityForRestaurant(
      restaurant.id,
      restaurant.active,
      {
        paused_until: restaurant.paused_until,
        pause_message: restaurant.pause_message,
        pause_type: restaurant.pause_type,
      }
    );
    if (!availability.can_order) {
      throw new PlaceOrderError('Restaurant is closed', 403, 'order_time', {
        is_temporarily_closed: availability.is_temporarily_closed,
        paused_until: availability.paused_until,
        pause_message: availability.pause_message,
        pause_type: availability.pause_type,
      });
    }
    try {
      await assertInstantOrderAllowed(restaurantConfig);
    } catch (e) {
      if (e instanceof ScheduleOrderValidationError) {
        throw new PlaceOrderError(e.message, e.statusCode, e.code, e.details);
      }
      throw e;
    }
  }

  if (payload.schedule_at) {
  const scheduleDate = new Date(payload.schedule_at);
    try {
      await assertScheduleAtAllowed({
        scheduleAt: scheduleDate,
        restaurant: {
          id: restaurant.id,
          schedule_order: Boolean(restaurant.schedule_order),
          active: Boolean(restaurant.active),
          paused_until: restaurant.paused_until,
          pause_message: restaurant.pause_message,
          pause_type: restaurant.pause_type,
        },
        restaurantConfig,
        schedules: scheduleRows,
        timeZone: sellingTz,
      });
    } catch (e) {
      if (e instanceof ScheduleOrderValidationError) {
        throw new PlaceOrderError(e.message, e.statusCode, e.code, e.details);
      }
      throw e;
    }
  }

  {
    let destLat: number | null = null;
    let destLng: number | null = null;
    if (payload.order_type === 'delivery') {
      const dest = await resolveDeliveryDestinationLatLng({
        userId,
        deliveryAddressId: payload.delivery_address_id,
        latitude: payload.latitude,
        longitude: payload.longitude,
      });
      destLat = dest.lat;
      destLng = dest.lng;
    }

    const emergencyPause = await evaluateEmergencyServicePause({
      orderType: payload.order_type,
      restaurantZoneId: restaurant.zone_id != null ? Number(restaurant.zone_id) : null,
      destinationLat: destLat,
      destinationLng: destLng,
    });
    if (emergencyPause.blocked) {
      throw new PlaceOrderError(emergencyPause.message, 403, EMERGENCY_SERVICE_PAUSED_CODE, {
        description: emergencyPause.description,
        paused_zone_id: emergencyPause.paused_zone_id,
      });
    }
  }

  // Only a new checkout carries a COD limit; it does not apply to a paid snapshot.
  const priced: CheckoutPricingSnapshot & { max_cod_order_amount?: number } =
    paidSnapshot ??
    (await calculateCheckoutPricing({
      payload,
      userId,
      isGuest,
      restaurant,
      sellingTz,
      dryRun,
      legacyPaidCheckout,
    }));
  const { pricing } = priced;
  const orderAmount = pricing.order_amount;

  const createdAtForOrder = new Date();
  const scheduleAt = payload.schedule_at ? new Date(payload.schedule_at) : createdAtForOrder;
  const scheduled =
    payload.order_type !== 'dine_in' &&
    isMarketplaceDeliveryPreorder({
      scheduled: true,
      schedule_at: payload.schedule_at ? scheduleAt : null,
      created_at: createdAtForOrder,
    });

  if (payload.payment_method === 'wallet' && user) {
    const availableMilli = await computeAvailableBalanceMilli(prisma, userId);
    if (availableMilli < toMilli(orderAmount)) {
      throw new PlaceOrderError('Insufficient wallet balance', 203, 'order_amount');
    }
  }

  if (
    payload.payment_method === 'cash_on_delivery' &&
    priced.max_cod_order_amount != null &&
    priced.max_cod_order_amount > 0 &&
    orderAmount > priced.max_cod_order_amount
  ) {
    throw new PlaceOrderError(
      `You cannot order more than ${priced.max_cod_order_amount} on COD`,
      203,
      'order_amount'
    );
  }

  let deliverySnapshot: { json: string | null; delivery_address_id: number | null } = {
    json: null,
    delivery_address_id: null,
  };
  if (payload.order_type === 'delivery') {
    deliverySnapshot = await buildDeliveryAddressSnapshot({
      userId,
      user,
      deliveryAddressId: payload.delivery_address_id,
      inline: {
        contact_person_name: payload.contact_person_name,
        contact_person_number: payload.contact_person_number,
        contact_person_email: payload.contact_person_email,
        address_type: payload.address_type,
        address: payload.address,
        floor: payload.floor,
        road: payload.road,
        house: payload.house,
        latitude: payload.latitude,
        longitude: payload.longitude,
      },
    });
    if (!deliverySnapshot.json) {
      throw new PlaceOrderError('Delivery address is required', 400, 'address');
    }
  }

  const placementNotes = sanitizeOrderNoteForPlacement(
    payload.order_note,
    deliverySnapshot.json,
    payload.delivery_instruction
  );

  let orderStatus = fulfillmentHold ? 'pending_payment' : 'pending';
  let paymentStatus = 'unpaid';
  let storedPaymentMethod = payload.payment_method;
  if (payload.payment_method === 'wallet') {
    paymentStatus = 'paid';
  }
  if (fulfillmentHold) {
    storedPaymentMethod = 'digital_payment';
  }

  let prepaidCheckout:
    | { paymentRequestId: string; gatewayMethod: string }
    | undefined;

  if (payload.payment_request_id) {
    try {
      const payment = await assertPaidCheckoutPayment({
        paymentRequestId: payload.payment_request_id,
        userId,
        orderAmount,
      });
      prepaidCheckout = {
        paymentRequestId: payment.id,
        gatewayMethod: payment.payment_method ?? 'hypay',
      };
      paymentStatus = 'paid';
      storedPaymentMethod = prepaidCheckout.gatewayMethod;
    } catch (e) {
      const msg = e instanceof CheckoutPaymentError ? e.message : 'Invalid payment';
      throw new PlaceOrderError(msg, 403, 'payment_request_id');
    }
  }

  if (dryRun) {
    const { max_cod_order_amount: _codLimit, ...pricingSnapshot } = priced;
    return {
      order: null,
      orderAmount,
      subtotal: pricing.subtotal,
      taxAdded: pricing.tax_added_to_total,
      delivery_charge: pricing.delivery_charge,
      pricing,
      pricingSnapshot,
    };
  }

  const persistOrder = async (tx: Prisma.TransactionClient) => {
    const created = await tx.orders.create({
      data: {
        user_id: userId,
        restaurant_id: payload.restaurant_id,
        order_amount: orderAmount,
        coupon_discount_amount: pricing.coupon_discount_amount,
        coupon_discount_title: priced.coupon?.title ?? null,
        coupon_code: payload.coupon_code ?? null,
        coupon_created_by: priced.coupon?.created_by ?? null,
        payment_status: paymentStatus,
        order_status: orderStatus,
        total_tax_amount: pricing.total_tax_amount,
        payment_method: storedPaymentMethod,
        order_type: payload.order_type,
        delivery_charge: pricing.delivery_charge,
        original_delivery_charge: priced.original_delivery_charge,
        order_note: placementNotes.order_note,
        delivery_address_id: deliverySnapshot.delivery_address_id,
        delivery_address: deliverySnapshot.json,
        schedule_at: scheduleAt,
        scheduled,
        restaurant_discount_amount: pricing.restaurant_discount_amount,
        ref_bonus_amount: pricing.ref_bonus_amount,
        zone_id: restaurant.zone_id != null ? Number(restaurant.zone_id) : null,
        dm_tips: pricing.dm_tips,
        distance: priced.distance_km,
        tax_status: pricing.tax_status,
        tax_percentage: pricing.tax_percentage,
        delivery_instruction: placementNotes.delivery_instruction,
        unavailable_item_note: payload.unavailable_item_note ?? null,
        cutlery: payload.cutlery ?? false,
        additional_charge: pricing.additional_charge,
        extra_packaging_amount: pricing.extra_packaging_amount,
        free_delivery_by: priced.free_delivery_by,
        is_guest: isGuest,
        checked: fulfillmentHold || (payload.payment_method === 'digital_payment' && !prepaidCheckout),
        otp: String(Math.floor(1000 + Math.random() * 9000)),
        pending: new Date(),
        confirmed: orderStatus === 'confirmed' ? new Date() : null,
        created_at: createdAtForOrder,
        updated_at: createdAtForOrder,
      },
    });

    const withOrderId = priced.lines.map((line) => ({
      ...snapshotLineToOrderDetail(line, createdAtForOrder),
      order_id: Number(created.id),
    }));
    await tx.order_details.createMany({ data: withOrderId });

    try {
      await incrementFoodSellCountsForOrder(
        tx,
        withOrderId.map((row) => ({
          food_id: row.food_id != null ? Number(row.food_id) : null,
          quantity: row.quantity != null ? Number(row.quantity) : null,
        }))
      );
    } catch (e: unknown) {
      if (e instanceof FoodStockInsufficientError) {
        throw new PlaceOrderError(e.message, 406, e.code);
      }
      throw e;
    }

    await tx.restaurants.update({
      where: { id: restaurant.id },
      data: { total_order: { increment: 1 } },
    });

    if (!isGuest) {
      await tx.users.update({
        where: { id: BigInt(userId) },
        data: { zone_id: restaurant.zone_id ?? undefined },
      });
    }

    if (payload.payment_method === 'wallet' && !isGuest) {
      try {
        await createWalletTransaction(tx, {
          userId,
          amount: orderAmount,
          transactionType: 'order_place',
          reference: Number(created.id),
          idempotencyKey: ledgerIdempotencyKey(
            'debit',
            'order_place',
            String(created.id)
          ),
          skipStatusCheck: true,
        });
      } catch (e) {
        if (e instanceof CustomerWalletError && e.code === 'insufficient_balance') {
          throw new PlaceOrderError('Insufficient wallet balance', 203, 'order_amount');
        }
        throw e;
      }
    }

    const { shouldEnqueueMarketplaceFulfillmentOutbox, ensureMarketplaceFulfillmentOutboxInTx } =
      await import('../../utils/payment/marketplaceFulfillmentOutbox');
    if (
      shouldEnqueueMarketplaceFulfillmentOutbox({
        fulfillmentHold,
        paymentMethod: storedPaymentMethod,
        prepaidCheckout: !!prepaidCheckout,
        orderStatus,
      })
    ) {
      await ensureMarketplaceFulfillmentOutboxInTx(tx, created.id);
    }

    if (prepaidCheckout && !dbTx) {
      // Same transaction as the order, so one payment can never create two orders.
      const { finalizePaidCheckoutOrderLinkInTx } = await import(
        '../../utils/payment/hypAtomicLegacyCheckoutLink'
      );
      await finalizePaidCheckoutOrderLinkInTx(tx, {
        paymentRequestId: prepaidCheckout.paymentRequestId,
        orderId: created.id,
        userId,
      });
    }

    return created;
  };

  let order: Awaited<ReturnType<typeof persistOrder>>;
  try {
    order = dbTx ? await persistOrder(dbTx) : await prisma.$transaction(persistOrder);
  } catch (e) {
    if (e instanceof CheckoutPaymentError && !dbTx) {
      const linked = await findPaymentRequestById(prepaidCheckout?.paymentRequestId ?? '');
      // The background worker created this order first: return that one.
      if (linked?.attribute === 'order') return executePlaceOrder(params);
      throw new PlaceOrderError(e.message, 403, 'payment_request_id');
    }
    throw e;
  }

  const postCommitCart = {
    userId,
    isGuest,
    isBuyNow: payload.is_buy_now ?? false,
    cartIds: priced.cart_ids.length
      ? priced.cart_ids.map((id) => BigInt(id))
      : payload.cart_id
        ? [BigInt(payload.cart_id)]
        : [],
  };

  if (!deferPostCommitSideEffects) {
    const {
      shouldEnqueueMarketplaceFulfillmentOutbox,
      triggerMarketplaceFulfillmentDispatchSafe,
    } = await import('../../utils/payment/marketplaceFulfillmentOutbox');
    const { triggerFulfillmentOutboxDispatchSafe } = await import(
      '../../utils/payment/orderFulfillmentOutbox'
    );

    if (prepaidCheckout) {
      triggerFulfillmentOutboxDispatchSafe(order.id, prepaidCheckout.paymentRequestId);
    } else if (
      shouldEnqueueMarketplaceFulfillmentOutbox({
        fulfillmentHold,
        paymentMethod: storedPaymentMethod,
        prepaidCheckout: false,
        orderStatus,
      })
    ) {
      triggerMarketplaceFulfillmentDispatchSafe(order.id);
    }

    await clearCartAfterOrder(postCommitCart);

    void markAbandonedCartRecovered({
      userId,
      isGuest,
      orderId: order.id,
    });
  }

  return {
    order,
    orderAmount,
    subtotal: pricing.subtotal,
    taxAdded: pricing.tax_added_to_total,
    delivery_charge: pricing.delivery_charge,
    pricing,
    postCommitCart: deferPostCommitSideEffects ? postCommitCart : undefined,
  };
}

