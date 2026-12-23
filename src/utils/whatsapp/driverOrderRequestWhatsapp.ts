import type { orders } from '@prisma/client';
import prisma from '../../config/database';
import { passesVehicleFilter } from '../deliveryman/orderHelpers';
import { passesDriverPoolSchedulePolicy, passesNotDigitalPending } from '../deliveryman/orderHelpers';
import { shouldEmitDriverOrderRequest } from '../deliveryman/pushTopics';
import { isWhatsappDriverNewOrderEnabled } from './config';
import { resolveDropOffTown } from './incomingOrderWhatsapp';
import { loadSuperAdminWhatsappOrderNotifySettings } from './incomingOrderWhatsappSettings';
import { enqueueWhatsappMessage } from './messages';
import {
  isUnconfirmedDigitalMarketplaceOrder,
  validateWhatsappTemplateVariables,
} from './orderCancellationWhatsappEligibility';
import { normalizePhoneE164 } from './phone';
import type { WhatsappLocale } from './types';

const DRIVER_ORDER_VAR_KEYS = ['1', '2', '3', '4'] as const;

export function driverOrderRequestWhatsappIdempotencyKey(
  orderId: string,
  deliveryManId: number
): string {
  return `driver_order_request:${orderId}:${deliveryManId}`;
}

export function parseDriverIdFromDriverOrderRequestKey(idempotencyKey: string): number | null {
  const parts = idempotencyKey.split(':');
  if (parts.length !== 3 || parts[0] !== 'driver_order_request') return null;
  const id = Number(parts[2]);
  return Number.isFinite(id) ? id : null;
}

function parseDriverLocale(raw: string | null | undefined): WhatsappLocale {
  const v = String(raw ?? 'he').trim().toLowerCase();
  return v.startsWith('en') ? 'en' : 'he';
}

export function buildDriverOrderRequestWhatsappVariables(input: {
  restaurantName: string;
  dropOffTown: string;
  payoutIls: number;
  orderId: string;
}): Record<string, string> {
  return {
    '1': input.restaurantName.slice(0, 120),
    '2': input.dropOffTown.slice(0, 120),
    '3': input.payoutIls.toFixed(2),
    '4': input.orderId,
  };
}

export function isOrderEligibleForDriverOrderRequestWhatsapp(order: orders): boolean {
  if (order.order_status === 'canceled' || order.order_status === 'failed') return false;
  if (order.order_status === 'pending_payment') return false;
  if (order.delivery_man_id != null) return false;
  if (isUnconfirmedDigitalMarketplaceOrder(order)) return false;
  if (!passesNotDigitalPending(order)) return false;
  if (!passesDriverPoolSchedulePolicy(order)) return false;
  return true;
}

export async function isDriverEligibleForOrderRequestWhatsapp(
  dm: {
    id: bigint;
    active: boolean;
    status: boolean;
    application_status: string;
    whatsapp_order_notify_opt_in: boolean;
    phone: string;
    type: string;
    vehicle_id: unknown;
  },
  order: orders
): Promise<boolean> {
  if (!dm.whatsapp_order_notify_opt_in) return false;
  if (!dm.active || !dm.status) return false;
  if (dm.application_status !== 'approved') return false;
  if (!normalizePhoneE164(dm.phone)) return false;
  const vehicleId = dm.vehicle_id != null ? Number(dm.vehicle_id) : null;
  return passesVehicleFilter(order, Number.isFinite(vehicleId) ? vehicleId : null, dm.type);
}

export async function revalidateDriverOrderRequestWhatsappBeforeSend(input: {
  orderId: bigint;
  deliveryManId: number;
  queuedAt: Date;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isWhatsappDriverNewOrderEnabled()) {
    return { ok: false, reason: 'driver_order_request_disabled' };
  }

  const settings = await loadSuperAdminWhatsappOrderNotifySettings();
  if (!settings.driverWhatsapp.notificationsEnabled) {
    return { ok: false, reason: 'driver_whatsapp_admin_disabled' };
  }

  const startedAt = settings.driverWhatsapp.notificationsStartedAt;
  if (startedAt && input.queuedAt.getTime() < startedAt.getTime()) {
    return { ok: false, reason: 'driver_whatsapp_before_enable_window' };
  }

  const [order, dm] = await Promise.all([
    prisma.orders.findUnique({ where: { id: input.orderId } }),
    prisma.delivery_men.findUnique({ where: { id: BigInt(input.deliveryManId) } }),
  ]);
  if (!order) return { ok: false, reason: 'order_not_found' };
  if (!dm) return { ok: false, reason: 'driver_not_found' };

  if (!isOrderEligibleForDriverOrderRequestWhatsapp(order)) {
    return { ok: false, reason: 'order_not_eligible' };
  }
  if (!(await shouldEmitDriverOrderRequest(order))) {
    return { ok: false, reason: 'order_not_in_driver_pool' };
  }
  if (!(await isDriverEligibleForOrderRequestWhatsapp(dm, order))) {
    return { ok: false, reason: 'driver_not_eligible' };
  }

  return { ok: true };
}

export async function revalidateQueuedDriverOrderRequestRow(
  messageId: bigint,
  idempotencyKey: string,
  orderId: number | null,
  queuedAt: Date
): Promise<boolean> {
  const driverId = parseDriverIdFromDriverOrderRequestKey(idempotencyKey);
  if (driverId == null || orderId == null) return true;

  const check = await revalidateDriverOrderRequestWhatsappBeforeSend({
    orderId: BigInt(orderId),
    deliveryManId: driverId,
    queuedAt,
  });
  if (check.ok) return true;

  await prisma.whatsapp_messages.update({
    where: { id: messageId },
    data: {
      status: 'skipped',
      error_message: check.reason.slice(0, 500),
      updated_at: new Date(),
    },
  });
  return false;
}

async function resolveOrderZoneId(order: orders): Promise<number | null> {
  if (order.zone_id != null) {
    const zid = Number(order.zone_id);
    if (Number.isFinite(zid)) return zid;
  }
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { zone_id: true, name: true },
  });
  if (restaurant?.zone_id == null) return null;
  const zid = Number(restaurant.zone_id);
  return Number.isFinite(zid) ? zid : null;
}

type DriverWhatsappRecipient = {
  id: number;
  phone: string;
  locale: WhatsappLocale;
};

async function listDriverWhatsappRecipients(order: orders): Promise<DriverWhatsappRecipient[]> {
  const zoneId = await resolveOrderZoneId(order);
  const restaurantId = Number(order.restaurant_id);
  const vehicleId =
    order.vehicle_id != null && Number.isFinite(Number(order.vehicle_id))
      ? Number(order.vehicle_id)
      : null;

  const select = {
    id: true,
    phone: true,
    active: true,
    status: true,
    application_status: true,
    whatsapp_order_notify_opt_in: true,
    whatsapp_locale: true,
    type: true,
    vehicle_id: true,
  } as const;

  const zoneDrivers =
    zoneId != null
      ? await prisma.delivery_men.findMany({
          where: {
            zone_id: zoneId,
            application_status: 'approved',
            status: true,
            active: true,
            whatsapp_order_notify_opt_in: true,
            type: 'zone_wise',
            ...(vehicleId != null ? { vehicle_id: vehicleId } : {}),
          },
          select,
        })
      : [];

  const restaurantDrivers = Number.isFinite(restaurantId)
    ? await prisma.delivery_men.findMany({
        where: {
          restaurant_id: restaurantId,
          application_status: 'approved',
          status: true,
          active: true,
          whatsapp_order_notify_opt_in: true,
          type: 'restaurant_wise',
        },
        select,
      })
    : [];

  const out: DriverWhatsappRecipient[] = [];
  const seen = new Set<number>();

  for (const dm of [...zoneDrivers, ...restaurantDrivers]) {
    const id = Number(dm.id);
    if (seen.has(id)) continue;
    if (!(await isDriverEligibleForOrderRequestWhatsapp(dm, order))) continue;
    const phone = normalizePhoneE164(dm.phone);
    if (!phone) continue;
    seen.add(id);
    out.push({ id, phone, locale: parseDriverLocale(dm.whatsapp_locale) });
  }
  return out;
}

/**
 * Called from driver pool FCM dispatch — does not change FCM/socket behavior.
 */
export async function dispatchDriverOrderRequestWhatsappForPool(order: orders): Promise<void> {
  const { isPartnerSandboxIsolatedRestaurant } = await import('../pos/sandbox/partnerSandboxIsolation');
  if (isPartnerSandboxIsolatedRestaurant(order.restaurant_id != null ? Number(order.restaurant_id) : null)) {
    return;
  }
  if (!isWhatsappDriverNewOrderEnabled()) return;

  const settings = await loadSuperAdminWhatsappOrderNotifySettings();
  if (!settings.driverWhatsapp.notificationsEnabled) return;

  if (!isOrderEligibleForDriverOrderRequestWhatsapp(order)) return;
  if (!(await shouldEmitDriverOrderRequest(order))) return;

  const recipients = await listDriverWhatsappRecipients(order);
  if (!recipients.length) return;

  const orderId = order.id.toString();
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { name: true },
  });
  const restaurantName = restaurant?.name?.trim() || 'Restaurant';
  const dropOffTown = await resolveDropOffTown(order);
  const { deliveryEarningFromOrder } = await import('../deliveryman/deliveryEarningAmount');
  const payoutIls = deliveryEarningFromOrder(order);

  for (const recipient of recipients) {
    const variables = buildDriverOrderRequestWhatsappVariables({
      restaurantName,
      dropOffTown,
      payoutIls,
      orderId,
    });
    if (!validateWhatsappTemplateVariables(variables, DRIVER_ORDER_VAR_KEYS)) continue;

    await enqueueWhatsappMessage({
      messageType: 'driver_order_request',
      locale: recipient.locale,
      toPhone: recipient.phone,
      variables,
      idempotencyKey: driverOrderRequestWhatsappIdempotencyKey(orderId, recipient.id),
      orderId: order.id,
      requireMarketingOptIn: false,
      sendNow: false,
    });
  }
}

export function triggerDriverOrderRequestWhatsappForPoolSafe(order: orders): void {
  void dispatchDriverOrderRequestWhatsappForPool(order).catch((e) => {
    console.error('[whatsapp] driver order_request dispatch failed (non-blocking)', e);
  });
}