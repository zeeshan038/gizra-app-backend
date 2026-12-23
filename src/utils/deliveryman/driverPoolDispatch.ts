import type { orders } from '@prisma/client';
import { isMarketplaceDeliveryPreorder } from '../order/marketplacePreorder';
import {
  DRIVER_SCHEDULE_POOL_WINDOW_MINUTES,
  passesDriverPoolSchedulePolicy,
  passesNotDigitalPending,
} from './orderHelpers';
import { shouldEmitDriverOrderRequest } from './pushTopics';
import { isPartnerSandboxIsolatedRestaurant } from '../pos/sandbox/partnerSandboxIsolation';

export type DriverPoolDispatchRejectionReason =
  | 'not_delivery'
  | 'already_assigned'
  | 'outside_preorder_pool_window'
  | 'digital_pending_unpaid'
  | 'not_pool_eligible_status'
  | 'no_broadcast_topics'
  | 'manual_dispatch_excluded'
  | 'sandbox_partner_isolated';

export type DriverPoolDispatchContext = {
  order_id: string;
  order_status: string;
  order_type: string;
  scheduled: boolean;
  is_preorder: boolean;
  schedule_at: string | null;
  zone_id: number | null;
  payment_method: string | null;
  payment_status: string | null;
  delivery_man_id: string | null;
  reason: DriverPoolDispatchRejectionReason;
  detail?: string;
};

function orderZoneId(order: orders): number | null {
  if (order.zone_id == null) return null;
  const zid = Number(order.zone_id);
  return Number.isFinite(zid) ? zid : null;
}

export function driverPoolDispatchContext(order: orders): Omit<
  DriverPoolDispatchContext,
  'reason' | 'detail'
> {
  const preorder = isMarketplaceDeliveryPreorder(order);
  return {
    order_id: order.id.toString(),
    order_status: order.order_status,
    order_type: order.order_type,
    scheduled: Boolean(order.scheduled),
    is_preorder: preorder,
    schedule_at: order.schedule_at?.toISOString() ?? null,
    zone_id: orderZoneId(order),
    payment_method: order.payment_method,
    payment_status: order.payment_status,
    delivery_man_id: order.delivery_man_id?.toString() ?? null,
  };
}

export function logDriverPoolDispatchRejection(
  order: orders,
  reason: DriverPoolDispatchRejectionReason,
  detail?: string
): void {
  const payload: DriverPoolDispatchContext = {
    ...driverPoolDispatchContext(order),
    reason,
    ...(detail ? { detail } : {}),
  };
  console.warn(`[driver-pool] dispatch_rejected ${JSON.stringify(payload)}`);
}

export type DriverPoolDispatchEvaluation =
  | { ok: true }
  | { ok: false; reason: DriverPoolDispatchRejectionReason; detail?: string };

/** Sync eligibility checks shared by socket, FCM, GET /latest, WhatsApp. */
export function evaluateDriverPoolDispatchSync(order: orders): DriverPoolDispatchEvaluation {
  if (isPartnerSandboxIsolatedRestaurant(order.restaurant_id != null ? Number(order.restaurant_id) : null)) {
    return { ok: false, reason: 'sandbox_partner_isolated' };
  }
  if (order.order_type !== 'delivery') {
    return { ok: false, reason: 'not_delivery' };
  }
  if (order.delivery_man_id != null) {
    return { ok: false, reason: 'already_assigned' };
  }
  if (Boolean(order.is_manual_dispatch)) {
    return { ok: false, reason: 'manual_dispatch_excluded' };
  }
  if (!passesDriverPoolSchedulePolicy(order)) {
    return {
      ok: false,
      reason: 'outside_preorder_pool_window',
      detail: `pool_window_minutes=${DRIVER_SCHEDULE_POOL_WINDOW_MINUTES}`,
    };
  }
  if (!passesNotDigitalPending(order)) {
    return { ok: false, reason: 'digital_pending_unpaid' };
  }
  return { ok: true };
}

/** Full pool broadcast eligibility (status model + zone topics). */
export async function evaluateDriverOrderRequestDispatch(
  order: orders
): Promise<DriverPoolDispatchEvaluation> {
  const sync = evaluateDriverPoolDispatchSync(order);
  if (!sync.ok) return sync;

  const emit = await shouldEmitDriverOrderRequest(order);
  if (!emit) {
    return { ok: false, reason: 'not_pool_eligible_status' };
  }

  return { ok: true };
}

export function shouldDeduplicateDriverPoolBroadcast(order: orders): boolean {
  return (
    isMarketplaceDeliveryPreorder(order) && order.driver_broadcast_sent_at != null
  );
}