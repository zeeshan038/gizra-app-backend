import { orders } from '@prisma/client';
import type { OrderRequestPayload, OrderUpdatedPayload } from '../types/sockets/realtime';
import {
  publishOrderNew,
  publishOrderRequest,
  publishOrderUpdated,
  publishOrderUpdatedToTopics,
} from './publish';
import { publishNewOrderToRestaurant } from '../utils/vendor/order/sseHub';
import {
  getManualDispatchBroadcastTopics,
  getOrderRequestBroadcastTopics,
} from '../utils/deliveryman/pushTopics';
import {
  evaluateDriverOrderRequestDispatch,
  logDriverPoolDispatchRejection,
} from '../utils/deliveryman/driverPoolDispatch';
import { sendOrderNotification } from '../utils/notifications/sendOrderNotification';
import { customerTrackingCopy } from '../utils/notifications/orderStatusMessage';
import { mapOrderCookingTimeForApi } from '../utils/vendor/order/cookingTime';
import { mapOrderIdentityFields } from '../utils/order/orderIdentity';
import { posVendorIncomingOrderEventId } from '../utils/notifications/posVendorFcm';
import { mapOrderScheduleContractWithBusinessTz } from '../utils/order/scheduleContract';

function plainId(value: { toString(): string } | null | undefined): string | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? String(n) : null;
}

export function emitNewOrderRealtime(payload: {
  order_id: string;
  restaurant_id: number;
  order_amount: number;
  order_type: string;
  payment_method: string | null;
  vendor_id?: number;
  scheduled?: boolean;
  schedule_at?: string | null;
  reminder?: boolean;
}): void {
  const fcmType = payload.scheduled ? 'scheduled_order' : 'new_order';
  const event_id = posVendorIncomingOrderEventId({
    restaurant_id: payload.restaurant_id,
    order_id: payload.order_id,
    fcm_type: fcmType,
    reminder: Boolean(payload.reminder),
  });
  const socketPayload = {
    order_id: payload.order_id,
    order_amount: payload.order_amount,
    order_type: payload.order_type,
    payment_method: payload.payment_method,
    scheduled: payload.scheduled,
    schedule_at: payload.schedule_at,
    reminder: payload.reminder,
    event_id,
  };
  publishNewOrderToRestaurant(payload.restaurant_id, socketPayload);

  publishOrderNew(
    {
      restaurant_id: payload.restaurant_id,
      ...socketPayload,
    },
    payload.vendor_id
  );
}

export async function buildOrderRequestPayload(order: orders): Promise<OrderRequestPayload> {
  const identity = mapOrderIdentityFields(order);
  const schedule = await mapOrderScheduleContractWithBusinessTz(order);
  return {
    order_id: order.id.toString(),
    restaurant_id: Number(order.restaurant_id),
    order_amount: Number(order.order_amount) || 0,
    order_type: order.order_type,
    payment_method: order.payment_method,
    order_status: order.order_status,
    zone_id: order.zone_id != null ? Number(order.zone_id) : null,
    vehicle_id: order.vehicle_id != null ? Number(order.vehicle_id) : null,
    is_manual_dispatch: Boolean(order.is_manual_dispatch),
    ...identity,
    ...schedule,
  };
}

/**
 * Realtime `order_request` for POS manual dispatch — same FCM topic rooms drivers join on connect.
 * Driver app on the request tab should refetch GET /delivery-man/orders/latest on this event.
 */
export async function emitManualDispatchOrderRequest(order: orders): Promise<void> {
  if (order.zone_id == null) return;
  const zoneId = Number(order.zone_id);
  if (!Number.isFinite(zoneId)) return;

  const topics = await getManualDispatchBroadcastTopics(zoneId);
  if (topics.length === 0) return;

  publishOrderRequest(topics, await buildOrderRequestPayload(order));
}

/** `order_request` for drivers when a delivery job is in the unassigned pool. */
export async function emitDriverOrderRequestIfEligible(order: orders): Promise<void> {
  const evaluation = await evaluateDriverOrderRequestDispatch(order);
  if (!evaluation.ok) {
    logDriverPoolDispatchRejection(order, evaluation.reason, evaluation.detail);
    return;
  }

  const topics = await getOrderRequestBroadcastTopics(order);
  if (topics.length === 0) {
    logDriverPoolDispatchRejection(order, 'no_broadcast_topics');
    return;
  }
  publishOrderRequest(topics, await buildOrderRequestPayload(order));
}

export function emitOrderStatusRealtime(order: orders): void {
  const tracking = customerTrackingCopy(order.order_status);
  const cooking = mapOrderCookingTimeForApi(order);
  const payload: OrderUpdatedPayload = {
    order_id: order.id.toString(),
    restaurant_id: Number(order.restaurant_id),
    user_id: plainId(order.user_id),
    delivery_man_id: plainId(order.delivery_man_id),
    order_status: order.order_status,
    status_label: tracking.status_label,
    message: tracking.message,
    tracking_step: tracking.tracking_step,
    order_amount: Number(order.order_amount) || 0,
    order_type: order.order_type,
    payment_method: order.payment_method,
    updated_at: (order.updated_at ?? new Date()).toISOString(),
    processing_time: cooking.processing_time,
    cooking_time_minutes: cooking.cooking_time_minutes,
    processing_started_at: cooking.processing_started_at,
    cooking_ready_by: cooking.cooking_ready_by,
    cooking_minutes_remaining: cooking.cooking_minutes_remaining,
  };
  publishOrderUpdated(payload);

  void (async () => {
    try {
      await emitDriverOrderRequestIfEligible(order);

      if (order.order_type === 'delivery' && order.delivery_man_id != null) {
        const topics = await getOrderRequestBroadcastTopics(order);
        publishOrderUpdatedToTopics(topics, payload);
      }

      await sendOrderNotification(order);
    } catch (err) {
      console.error('[socket] driver pool realtime failed', err);
    }
  })();
}
