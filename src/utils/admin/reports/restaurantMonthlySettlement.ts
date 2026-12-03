import { roundMoney } from '../../vendor/walletHelpers';
import { manualDispatchCommissionBase } from '../../order/manualDispatchMoney';

export const SETTLEMENT_REFUNDED_STATUSES = [
  'refunded_with_delivery_charge',
  'refunded_without_delivery_charge',
] as const;

export type SettlementBucket = 'marketplace_credit' | 'manual_debit' | 'unresolved';

export type SettlementOrderRow = {
  is_manual_dispatch: boolean;
  received_by: string;
  order_amount: unknown;
  additional_charge?: unknown;
  extra_packaging_amount?: unknown;
  delivery_charge?: unknown;
  total_tax_amount?: unknown;
  dm_tips?: unknown;
  coupon_discount_amount?: unknown;
  restaurant_discount_amount?: unknown;
  ref_bonus_amount?: unknown;
  original_delivery_charge?: unknown;
};

export type SettlementTransactionRow = {
  restaurant_amount: unknown;
  tax: unknown;
  admin_commission: unknown;
  delivery_charge: unknown;
  commission_percentage?: number | null;
  additional_charge?: number | null;
  status?: string | null;
};

function n(v: unknown): number {
  return Number(v ?? 0) || 0;
}

/** Marketplace: Gizra collected. Manual dispatch: restaurant collected at store. */
export function classifySettlementBucket(
  order: Pick<SettlementOrderRow, 'is_manual_dispatch' | 'received_by'>
): SettlementBucket {
  const manual = Boolean(order.is_manual_dispatch);
  const receivedBy = String(order.received_by ?? '').toLowerCase();

  if (manual && receivedBy === 'restaurant') return 'manual_debit';
  if (!manual && receivedBy === 'admin') return 'marketplace_credit';
  return 'unresolved';
}

/**
 * Food commission for manual dispatch using the rate stored on the transaction
 * (not current business settings) and order amounts at settlement time.
 */
export function manualDispatchFoodCommission(
  order: SettlementOrderRow,
  commissionPercentage: number | null | undefined
): number {
  const base = manualDispatchCommissionBase(order);
  const rate = commissionPercentage != null && commissionPercentage > 0 ? commissionPercentage : 0;
  return roundMoney(base * (rate / 100));
}

/** Full delivery fee owed on manual dispatch (stored on transaction row). */
export function manualDispatchDeliveryFee(tx: Pick<SettlementTransactionRow, 'delivery_charge'>): number {
  return roundMoney(n(tx.delivery_charge));
}

export function marketplaceCreditAmount(
  tx: Pick<SettlementTransactionRow, 'restaurant_amount' | 'tax'>
): number {
  return roundMoney(n(tx.restaurant_amount) - n(tx.tax));
}

export type PerOrderSettlement = {
  bucket: SettlementBucket;
  marketplace_credit: number;
  manual_commission: number;
  manual_delivery_fee: number;
  manual_debit: number;
  net_contribution: number;
};

export function settleRestaurantOrderRow(
  order: SettlementOrderRow,
  tx: SettlementTransactionRow
): PerOrderSettlement {
  if (tx.status && SETTLEMENT_REFUNDED_STATUSES.includes(tx.status as (typeof SETTLEMENT_REFUNDED_STATUSES)[number])) {
    return {
      bucket: 'unresolved',
      marketplace_credit: 0,
      manual_commission: 0,
      manual_delivery_fee: 0,
      manual_debit: 0,
      net_contribution: 0,
    };
  }

  const bucket = classifySettlementBucket(order);

  if (bucket === 'marketplace_credit') {
    const credit = marketplaceCreditAmount(tx);
    return {
      bucket,
      marketplace_credit: credit,
      manual_commission: 0,
      manual_delivery_fee: 0,
      manual_debit: 0,
      net_contribution: credit,
    };
  }

  if (bucket === 'manual_debit') {
    const manual_commission = manualDispatchFoodCommission(order, tx.commission_percentage);
    const manual_delivery_fee = manualDispatchDeliveryFee(tx);
    const manual_debit = roundMoney(manual_commission + manual_delivery_fee);
    return {
      bucket,
      marketplace_credit: 0,
      manual_commission,
      manual_delivery_fee,
      manual_debit,
      net_contribution: roundMoney(-manual_debit),
    };
  }

  return {
    bucket: 'unresolved',
    marketplace_credit: 0,
    manual_commission: 0,
    manual_delivery_fee: 0,
    manual_debit: 0,
    net_contribution: 0,
  };
}

export type RestaurantSettlementAggRow = {
  restaurant_id: number;
  orders: number;
  order_amount: number;
  restaurant_amount: number;
  restaurant_earned: number;
  admin_commission: number;
  tax: number;
  discount: number;
  marketplace_order_count: number;
  marketplace_credit: number;
  manual_dispatch_order_count: number;
  manual_dispatch_commission: number;
  manual_dispatch_delivery_fee: number;
  manual_dispatch_debit: number;
  net_balance: number;
  unresolved_settlement_order_count: number;
};

export type RestaurantSettlementSummary = {
  total_orders: number;
  total_order_amount: number;
  total_restaurant_earned: number;
  total_admin_commission: number;
  marketplace_order_count: number;
  marketplace_credit: number;
  manual_dispatch_order_count: number;
  manual_dispatch_commission: number;
  manual_dispatch_delivery_fee: number;
  manual_dispatch_debit: number;
  net_balance: number;
  unresolved_settlement_order_count: number;
};

/** PostgreSQL expression: food commission from historical order + ot.commission_percentage. */
export const SQL_MANUAL_FOOD_COMMISSION = `
  ROUND(
    (
      (
        o.order_amount::numeric
        - COALESCE(o.additional_charge, 0)
        - COALESCE(o.extra_packaging_amount, 0)
        - COALESCE(o.delivery_charge, 0)
        - COALESCE(o.total_tax_amount, 0)
        - COALESCE(o.dm_tips, 0)
        + COALESCE(o.coupon_discount_amount, 0)
        + COALESCE(o.restaurant_discount_amount, 0)
        + COALESCE(o.ref_bonus_amount, 0)
      ) * COALESCE(NULLIF(ot.commission_percentage, 0), 0) / 100
    )::numeric,
    2
  )::double precision
`;

export function normalizeSettlementAggRow(row: RestaurantSettlementAggRow): RestaurantSettlementAggRow {
  return {
    ...row,
    order_amount: roundMoney(row.order_amount),
    restaurant_amount: roundMoney(row.restaurant_amount),
    restaurant_earned: roundMoney(row.restaurant_earned),
    admin_commission: roundMoney(row.admin_commission),
    tax: roundMoney(row.tax),
    discount: roundMoney(row.discount),
    marketplace_credit: roundMoney(row.marketplace_credit),
    manual_dispatch_commission: roundMoney(row.manual_dispatch_commission),
    manual_dispatch_delivery_fee: roundMoney(row.manual_dispatch_delivery_fee),
    manual_dispatch_debit: roundMoney(row.manual_dispatch_debit),
    net_balance: roundMoney(row.net_balance),
  };
}

export function normalizeSettlementSummary(row: RestaurantSettlementSummary): RestaurantSettlementSummary {
  return {
    ...row,
    total_order_amount: roundMoney(row.total_order_amount),
    total_restaurant_earned: roundMoney(row.total_restaurant_earned),
    total_admin_commission: roundMoney(row.total_admin_commission),
    marketplace_credit: roundMoney(row.marketplace_credit),
    manual_dispatch_commission: roundMoney(row.manual_dispatch_commission),
    manual_dispatch_delivery_fee: roundMoney(row.manual_dispatch_delivery_fee),
    manual_dispatch_debit: roundMoney(row.manual_dispatch_debit),
    net_balance: roundMoney(row.net_balance),
  };
}