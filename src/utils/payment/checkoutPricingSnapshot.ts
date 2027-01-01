import type { Prisma } from '@prisma/client';
import type { PlaceOrderPricing } from '../../controllers/consumer/placeOrderLogic';
import { CheckoutPaymentError, parsePaymentAdditionalData } from './checkoutPayment';
import type { PaymentRequestRow } from './paymentRequestRepository';

export const CHECKOUT_PRICING_SNAPSHOT_VERSION = 1;

/** Order line exactly as it will be stored; dates and order id are added when the order is created. */
export type CheckoutSnapshotLine = {
  food_id: number;
  price: number;
  quantity: number;
  variation: string;
  add_ons: string;
  discount_on_food: number;
  discount_type: string;
  /** Absent on snapshots saved before campaign discounts existed. */
  discount_source?: string | null;
  promo_campaign_id?: number | null;
  tax_amount: number;
  total_add_on_price: number;
  food_details: string;
};

/**
 * Server-calculated price of a pay-first checkout, saved with the payment request when the
 * payment starts. The order is created from it, so a menu, coupon, cart or fee change between
 * paying and creating the order cannot change the total the customer already paid.
 */
export type CheckoutPricingSnapshot = {
  version: typeof CHECKOUT_PRICING_SNAPSHOT_VERSION;
  created_at: string;
  restaurant_id: number;
  lines: CheckoutSnapshotLine[];
  cart_ids: string[];
  pricing: PlaceOrderPricing;
  coupon: { title: string | null; code: string | null; created_by: string | null } | null;
  original_delivery_charge: number;
  free_delivery_by: string | null;
  distance_km: number;
};

/** null = payment started before snapshots existed. Throws when a stored snapshot is unusable. */
export function readCheckoutPricingSnapshot(
  payment: PaymentRequestRow
): CheckoutPricingSnapshot | null {
  const raw = parsePaymentAdditionalData(payment).pricing_snapshot;
  if (raw == null) return null;
  const snapshot = raw as CheckoutPricingSnapshot;
  if (
    snapshot.version !== CHECKOUT_PRICING_SNAPSHOT_VERSION ||
    !Array.isArray(snapshot.lines) ||
    !snapshot.lines.length ||
    !Number.isFinite(snapshot.pricing?.order_amount)
  ) {
    // Never fall back to repricing: the customer has already paid the stored amount.
    throw new CheckoutPaymentError('Stored checkout pricing is invalid; manual review required');
  }
  return snapshot;
}

export function snapshotLineToOrderDetail(
  line: CheckoutSnapshotLine,
  now: Date
): Prisma.order_detailsCreateManyInput {
  return { ...line, quantity: BigInt(line.quantity), created_at: now, updated_at: now };
}
