import type { orders } from '@prisma/client';
import prisma from '../../config/database';
import { getBusinessSetting } from '../deliveryman/orderHelpers';
import { shouldEmitDriverOrderRequest } from '../deliveryman/pushTopics';
import { notPosWhere } from '../vendor/order/query';
import { isWhatsappSuperAdminStuckOrderEnabled } from './config';
import { resolveOrderNumberForTemplate } from './incomingOrderWhatsapp';
import { normalizePhoneE164 } from './phone';
import { loadSuperAdminWhatsappOrderNotifySettings } from './incomingOrderWhatsappSettings';
import { enqueueWhatsappMessage } from './messages';
import { validateWhatsappTemplateVariables } from './orderCancellationWhatsappEligibility';
import {
  effectiveStuckDurationMs,
  isOrderExcludedFromStuckWhatsapp,
  isRestaurantConfirmPendingStuck,
  isScheduledOrderEligibleForStuckAlerts,
  localizedStuckOrderDelayReason,
  parseStuckOrderDelayTypeFromIdempotencyKey,
  resolveDriverAssignmentEligibilityAnchor,
  type StuckOrderDelayType,
} from './stuckOrderWhatsappEligibility';
import type { WhatsappLocale } from './types';

const STUCK_VAR_KEYS = ['1', '2', '3'] as const;

export function buildSuperAdminStuckOrderVariables(input: {
  orderNumber: string;
  restaurantName: string;
  delayType: StuckOrderDelayType;
  locale: WhatsappLocale;
}): Record<string, string> {
  return {
    '1': input.orderNumber,
    '2': input.restaurantName.slice(0, 120),
    '3': localizedStuckOrderDelayReason(input.delayType, input.locale),
  };
}

export function superAdminStuckOrderIdempotencyKey(
  delayType: StuckOrderDelayType,
  orderId: string,
  toPhoneE164: string
): string {
  const phone = normalizePhoneE164(toPhoneE164) ?? toPhoneE164.trim();
  return `super_admin_stuck_order:${delayType}:${orderId}:${phone}`;
}

export async function isDriverUnassignedStuck(input: {
  order: orders;
  thresholdMinutes: number;
  monitoringStartedAt: Date | null;
  now?: Date;
}): Promise<boolean> {
  const { order } = input;
  if (isOrderExcludedFromStuckWhatsapp(order)) return false;
  if (order.order_type !== 'delivery' || order.delivery_man_id != null) return false;
  if (order.is_manual_dispatch) return false;
  if (!isScheduledOrderEligibleForStuckAlerts(order)) return false;
  if (!(await shouldEmitDriverOrderRequest(order))) return false;

  const orderConfirmationModel =
    (await getBusinessSetting('order_confirmation_model')) ??
    process.env.ORDER_CONFIRMATION_MODEL ??
    'restaurant';

  const anchorMs = resolveDriverAssignmentEligibilityAnchor(order, orderConfirmationModel);
  if (anchorMs == null) return false;

  const durationMs = effectiveStuckDurationMs(
    (input.now ?? new Date()).getTime(),
    anchorMs,
    input.monitoringStartedAt
  );
  return durationMs >= input.thresholdMinutes * 60_000;
}

async function loadRestaurantName(restaurantId: number): Promise<string> {
  const row = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { name: true },
  });
  return row?.name?.trim() || 'Restaurant';
}

export async function enqueueSuperAdminStuckOrderWhatsapp(input: {
  order: orders;
  delayType: StuckOrderDelayType;
  locale: WhatsappLocale;
  toPhone: string;
}): Promise<{ id: string; status: string; skipped?: string }> {
  if (!isWhatsappSuperAdminStuckOrderEnabled()) {
    return { id: '0', status: 'skipped', skipped: 'super_admin_stuck_order_disabled' };
  }

  const orderId = input.order.id.toString();
  const orderNumber = resolveOrderNumberForTemplate({
    id: input.order.id,
    restaurant_order_ref: input.order.restaurant_order_ref,
  });
  const restaurantName = await loadRestaurantName(Number(input.order.restaurant_id));
  const variables = buildSuperAdminStuckOrderVariables({
    orderNumber,
    restaurantName,
    delayType: input.delayType,
    locale: input.locale,
  });
  if (!validateWhatsappTemplateVariables(variables, STUCK_VAR_KEYS)) {
    return { id: '0', status: 'skipped', skipped: 'invalid_template_variables' };
  }

  return enqueueWhatsappMessage({
    messageType: 'super_admin_stuck_order',
    locale: input.locale,
    toPhone: input.toPhone,
    variables,
    idempotencyKey: superAdminStuckOrderIdempotencyKey(
      input.delayType,
      orderId,
      input.toPhone
    ),
    orderId: input.order.id,
    requireMarketingOptIn: false,
    sendNow: false,
  });
}

export async function revalidateSuperAdminStuckOrderBeforeSend(
  orderId: bigint,
  delayType: StuckOrderDelayType
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isWhatsappSuperAdminStuckOrderEnabled()) {
    return { ok: false, reason: 'super_admin_stuck_order_disabled' };
  }

  const settings = await loadSuperAdminWhatsappOrderNotifySettings({
    newOrderEnvEnabled: false,
    stuckOrderEnvEnabled: true,
  });
  if (!settings.stuckOrder.alertsEnabled) {
    return { ok: false, reason: 'stuck_order_alerts_disabled' };
  }

  const order = await prisma.orders.findUnique({ where: { id: orderId } });
  if (!order) return { ok: false, reason: 'order_not_found' };

  const monitoringStartedAt = settings.stuckOrder.monitoringStartedAt;
  const now = new Date();

  if (delayType === 'restaurant_confirm_pending') {
    const stuck = isRestaurantConfirmPendingStuck({
      order,
      thresholdMinutes: settings.stuckOrder.restaurantConfirmPendingMinutes,
      monitoringStartedAt,
      now,
    });
    return stuck ? { ok: true } : { ok: false, reason: 'no_longer_stuck' };
  }

  const stuck = await isDriverUnassignedStuck({
    order,
    thresholdMinutes: settings.stuckOrder.driverUnassignedMinutes,
    monitoringStartedAt,
    now,
  });
  return stuck ? { ok: true } : { ok: false, reason: 'no_longer_stuck' };
}

export async function revalidateQueuedStuckOrderRow(
  messageId: bigint,
  idempotencyKey: string,
  orderId: number | null
): Promise<boolean> {
  const delayType = parseStuckOrderDelayTypeFromIdempotencyKey(idempotencyKey);
  if (!delayType || orderId == null) return true;

  const check = await revalidateSuperAdminStuckOrderBeforeSend(BigInt(orderId), delayType);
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

export async function tickSuperAdminStuckOrderWhatsappScan(): Promise<void> {
  if (!isWhatsappSuperAdminStuckOrderEnabled()) return;

  const settings = await loadSuperAdminWhatsappOrderNotifySettings({
    newOrderEnvEnabled: false,
    stuckOrderEnvEnabled: true,
  });
  if (!settings.stuckOrder.alertsEnabled) return;

  const recipients = settings.recipients.filter((r) => r.enabled);
  if (!recipients.length) return;

  const monitoringStartedAt = settings.stuckOrder.monitoringStartedAt;
  if (!monitoringStartedAt) return;

  const now = new Date();
  const recentCutoff = new Date(now.getTime() - 48 * 60 * 60_000);
  const confirmThreshold = settings.stuckOrder.restaurantConfirmPendingMinutes;
  const driverThreshold = settings.stuckOrder.driverUnassignedMinutes;

  const confirmCandidates = await prisma.orders.findMany({
    where: {
      ...notPosWhere,
      order_status: 'pending',
      confirmed: null,
      created_at: { gte: recentCutoff },
    },
    take: 40,
    orderBy: { id: 'asc' },
  });

  for (const order of confirmCandidates) {
    if (
      !isRestaurantConfirmPendingStuck({
        order,
        thresholdMinutes: confirmThreshold,
        monitoringStartedAt,
        now,
      })
    ) {
      continue;
    }
    for (const recipient of recipients) {
      await enqueueSuperAdminStuckOrderWhatsapp({
        order,
        delayType: 'restaurant_confirm_pending',
        locale: recipient.locale,
        toPhone: recipient.phone,
      });
    }
  }

  const driverCandidates = await prisma.orders.findMany({
    where: {
      ...notPosWhere,
      order_type: 'delivery',
      delivery_man_id: null,
      is_manual_dispatch: false,
      order_status: { in: ['pending', 'confirmed', 'accepted', 'processing', 'handover'] },
      created_at: { gte: recentCutoff },
    },
    take: 40,
    orderBy: { id: 'asc' },
  });

  for (const order of driverCandidates) {
    if (
      !(await isDriverUnassignedStuck({
        order,
        thresholdMinutes: driverThreshold,
        monitoringStartedAt,
        now,
      }))
    ) {
      continue;
    }
    for (const recipient of recipients) {
      await enqueueSuperAdminStuckOrderWhatsapp({
        order,
        delayType: 'driver_unassigned',
        locale: recipient.locale,
        toPhone: recipient.phone,
      });
    }
  }
}