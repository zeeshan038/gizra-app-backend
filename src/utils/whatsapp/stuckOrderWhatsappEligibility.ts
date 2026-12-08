import type { orders } from '@prisma/client';
import { DRIVER_SCHEDULE_POOL_WINDOW_MINUTES, passesScheduleWindow } from '../deliveryman/orderHelpers';
import { isMarketplaceDeliveryPreorder } from '../order/marketplacePreorder';
import { isUnconfirmedDigitalMarketplaceOrder } from './orderCancellationWhatsappEligibility';
import type { WhatsappLocale } from './types';

export type StuckOrderDelayType = 'restaurant_confirm_pending' | 'driver_unassigned';

const TERMINAL_STATUSES = new Set([
  'canceled',
  'failed',
  'delivered',
  'refunded',
  'refund_requested',
  'refund_request_canceled',
]);

export function isOrderExcludedFromStuckWhatsapp(order: {
  order_status: string;
  order_type: string;
  payment_method: string | null;
  payment_status: string | null;
}): boolean {
  const status = order.order_status.trim().toLowerCase();
  if (TERMINAL_STATUSES.has(status)) return true;
  if (status === 'pending_payment') return true;
  if (order.order_type === 'pos') return true;
  if (isUnconfirmedDigitalMarketplaceOrder(order)) return true;
  return false;
}

/** Scheduled far-future jobs are not monitored until inside the driver pool / vendor prep window. */
export function isScheduledOrderEligibleForStuckAlerts(order: {
  scheduled: boolean;
  schedule_at: Date | null;
  created_at: Date | null;
}): boolean {
  if (!isMarketplaceDeliveryPreorder(order) || !order.schedule_at || !order.created_at) {
    return true;
  }
  return passesScheduleWindow(
    {
      schedule_at: order.schedule_at,
      created_at: order.created_at,
    } as orders,
    DRIVER_SCHEDULE_POOL_WINDOW_MINUTES
  );
}

export function effectiveStuckDurationMs(
  nowMs: number,
  conditionAnchorMs: number,
  monitoringStartedAt: Date | null
): number {
  const floorMs = monitoringStartedAt?.getTime() ?? conditionAnchorMs;
  const startMs = Math.max(conditionAnchorMs, floorMs);
  return Math.max(0, nowMs - startMs);
}

export function resolveRestaurantConfirmPendingAnchor(order: {
  pending: Date | null;
  created_at: Date | null;
}): number | null {
  const anchor = order.pending ?? order.created_at;
  return anchor ? anchor.getTime() : null;
}

/**
 * When the order became eligible for platform driver assignment (mirrors driver pool rules).
 */
export function resolveDriverAssignmentEligibilityAnchor(
  order: orders,
  orderConfirmationModel: string
): number | null {
  if (order.order_type !== 'delivery' || order.delivery_man_id != null) return null;
  if (order.is_manual_dispatch) return null;

  const status = order.order_status;
  if (
    status === 'confirmed' ||
    status === 'accepted' ||
    status === 'processing' ||
    status === 'handover'
  ) {
    const ts =
      order.confirmed ?? order.accepted ?? order.processing ?? order.handover ?? order.pending;
    return ts?.getTime() ?? null;
  }

  if (status === 'pending' && orderConfirmationModel === 'deliveryman') {
    if (order.subscription_id != null || order.payment_method === 'cash_on_delivery') {
      const ts = order.pending ?? order.created_at;
      return ts?.getTime() ?? null;
    }
  }
  return null;
}

export function isRestaurantConfirmPendingStuck(input: {
  order: orders;
  thresholdMinutes: number;
  monitoringStartedAt: Date | null;
  now?: Date;
}): boolean {
  const { order } = input;
  if (isOrderExcludedFromStuckWhatsapp(order)) return false;
  if (order.order_status !== 'pending' || order.confirmed != null) return false;
  if (!isScheduledOrderEligibleForStuckAlerts(order)) return false;

  const anchorMs = resolveRestaurantConfirmPendingAnchor(order);
  if (anchorMs == null) return false;

  const durationMs = effectiveStuckDurationMs(
    (input.now ?? new Date()).getTime(),
    anchorMs,
    input.monitoringStartedAt
  );
  return durationMs >= input.thresholdMinutes * 60_000;
}

export function localizedStuckOrderDelayReason(
  delayType: StuckOrderDelayType,
  locale: WhatsappLocale
): string {
  if (delayType === 'restaurant_confirm_pending') {
    return locale === 'he'
      ? 'המסעדה טרם אישרה את ההזמנה'
      : 'Restaurant confirmation still pending';
  }
  return locale === 'he' ? 'טרם שובץ שליח להזמנה' : 'No driver assigned yet';
}

export function parseStuckOrderDelayTypeFromIdempotencyKey(
  idempotencyKey: string
): StuckOrderDelayType | null {
  const parts = idempotencyKey.split(':');
  if (parts.length < 4 || parts[0] !== 'super_admin_stuck_order') return null;
  const t = parts[1];
  if (t === 'restaurant_confirm_pending' || t === 'driver_unassigned') return t;
  return null;
}