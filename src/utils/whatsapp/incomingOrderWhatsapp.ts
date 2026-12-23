import prisma from '../../config/database';
import {
  isWhatsappRestaurantNewOrderEnabled,
  isWhatsappRestaurantNewOrderV3Enabled,
  isWhatsappSuperAdminNewOrderEnabled,
} from './config';
import { localizedOrderTypeLabel } from './orderTypeLabels';
import {
  isRestaurantWhatsappPanelGloballyEnabled,
  loadRestaurantWhatsappOrderNotifySettings,
  loadSuperAdminWhatsappOrderNotifySettings,
} from './incomingOrderWhatsappSettings';
import { normalizePhoneE164 } from './phone';
import { enqueueWhatsappMessage } from './messages';
import {
  aggregateIncomingOrderWhatsappLeg,
  interpretRestaurantNewOrderWhatsappEnqueue,
  notifyRestaurantNewOrderWhatsappV2,
  type RestaurantNewOrderWhatsappDispatch,
} from './restaurantNotify';
import type { WhatsappLocale } from './types';
import { isOrderOpenForIncomingOrderWhatsapp } from './orderCancellationWhatsappEligibility';
import { resolveDropOffTown } from './dropOffTown';
import { isPartnerSandboxIsolatedRestaurant } from '../pos/sandbox/partnerSandboxIsolation';

export { resolveDropOffTown } from './dropOffTown';

function formatIls(amount: number): string {
  const n = Number.isFinite(amount) ? amount : 0;
  return n.toFixed(2);
}

export function buildRestaurantNewOrderV3Variables(input: {
  restaurantName: string;
  orderNumber: string;
  orderId: string;
  orderAmount: number;
  orderType: string;
  locale: WhatsappLocale;
}): Record<string, string> {
  return {
    '1': input.restaurantName,
    '2': input.orderNumber,
    '3': formatIls(input.orderAmount),
    '4': localizedOrderTypeLabel(input.orderType, input.locale),
    '5': input.orderId,
  };
}

export function buildSuperAdminNewOrderVariables(input: {
  restaurantName: string;
  dropOffTown: string;
  orderAmount: number;
}): Record<string, string> {
  return {
    '1': input.restaurantName,
    '2': input.dropOffTown,
    '3': formatIls(input.orderAmount),
  };
}

export function whatsappIdempotencyKey(
  messageType: string,
  orderId: string,
  toPhoneE164: string
): string {
  const phone = normalizePhoneE164(toPhoneE164) ?? toPhoneE164.trim();
  return `${messageType}:${orderId}:${phone}`;
}

export function resolveOrderNumberForTemplate(order: {
  id: bigint;
  restaurant_order_ref: string | null;
}): string {
  const ref = order.restaurant_order_ref?.trim();
  if (ref) return ref;
  return order.id.toString();
}

async function resolveRestaurantFallbackPhone(restaurantId: number): Promise<{
  phone: string | null;
  name: string;
  locale: WhatsappLocale;
}> {
  const { resolveRestaurantPhoneForWhatsapp } = await import('./restaurantNotify');
  return resolveRestaurantPhoneForWhatsapp(restaurantId);
}

async function dispatchRestaurantV3(input: {
  orderId: string;
  restaurantId: number;
  orderAmount: number;
  orderNumber: string;
  orderType: string;
  restaurantName: string;
}): Promise<RestaurantNewOrderWhatsappDispatch> {
  const settings = await loadRestaurantWhatsappOrderNotifySettings(input.restaurantId);
  let recipients = settings?.enabled ? settings.recipients : [];

  if (!recipients.length) {
    const fallback = await resolveRestaurantFallbackPhone(input.restaurantId);
    if (fallback.phone) {
      recipients = [{ phone: fallback.phone, locale: fallback.locale }];
    }
  }

  if (!recipients.length) {
    return { stampChannel: false, reason: 'restaurant_phone_missing' };
  }

  const results: RestaurantNewOrderWhatsappDispatch[] = [];
  for (const recipient of recipients) {
    const variables = buildRestaurantNewOrderV3Variables({
      restaurantName: input.restaurantName,
      orderNumber: input.orderNumber,
      orderId: input.orderId,
      orderAmount: input.orderAmount,
      orderType: input.orderType,
      locale: recipient.locale,
    });
    const result = await enqueueWhatsappMessage({
      messageType: 'restaurant_new_order_v3',
      locale: recipient.locale,
      toPhone: recipient.phone,
      variables,
      idempotencyKey: whatsappIdempotencyKey(
        'restaurant_new_order_v3',
        input.orderId,
        recipient.phone
      ),
      orderId: BigInt(input.orderId),
      requireMarketingOptIn: false,
    });
    results.push(interpretRestaurantNewOrderWhatsappEnqueue(result));
  }
  return aggregateIncomingOrderWhatsappLeg(results);
}

async function dispatchSuperAdmin(input: {
  orderId: string;
  restaurantId: number;
  orderAmount: number;
  restaurantName: string;
  dropOffTown: string;
}): Promise<RestaurantNewOrderWhatsappDispatch> {
  if (!isWhatsappSuperAdminNewOrderEnabled()) {
    return interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'super_admin_new_order_disabled',
    });
  }

  const settings = await loadSuperAdminWhatsappOrderNotifySettings(true);
  if (!settings.enabled) {
    return interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'super_admin_new_order_disabled',
    });
  }

  const active = settings.recipients.filter((r) => r.enabled);
  if (!active.length) {
    return { stampChannel: false, reason: 'super_admin_recipients_missing' };
  }

  const results: RestaurantNewOrderWhatsappDispatch[] = [];
  for (const recipient of active) {
    const result = await enqueueWhatsappMessage({
      messageType: 'super_admin_new_order',
      locale: recipient.locale,
      toPhone: recipient.phone,
      variables: buildSuperAdminNewOrderVariables({
        restaurantName: input.restaurantName,
        dropOffTown: input.dropOffTown,
        orderAmount: input.orderAmount,
      }),
      idempotencyKey: whatsappIdempotencyKey(
        'super_admin_new_order',
        input.orderId,
        recipient.phone
      ),
      orderId: BigInt(input.orderId),
      requireMarketingOptIn: false,
    });
    results.push(interpretRestaurantNewOrderWhatsappEnqueue(result));
  }
  return aggregateIncomingOrderWhatsappLeg(results);
}

/**
 * Fulfillment outbox: restaurant + super-admin WhatsApp legs (independent handoff).
 */
export async function dispatchIncomingOrderWhatsappFulfillment(input: {
  orderId: string;
  restaurantId: number;
  orderAmount: number;
}): Promise<{
  restaurant: RestaurantNewOrderWhatsappDispatch;
  admin: RestaurantNewOrderWhatsappDispatch;
}> {
  const restaurantPanelOff = !(await isRestaurantWhatsappPanelGloballyEnabled());
  const restaurantMasterOff =
    !isWhatsappRestaurantNewOrderEnabled() || restaurantPanelOff;

  const order = await prisma.orders.findUnique({
    where: { id: BigInt(input.orderId) },
    select: {
      id: true,
      order_type: true,
      order_status: true,
      delivery_address: true,
      delivery_address_id: true,
      zone_id: true,
      restaurant_order_ref: true,
      restaurant_id: true,
    },
  });
  if (!order) {
    const missing = { stampChannel: false, reason: 'order_not_found' } as const;
    return { restaurant: missing, admin: missing };
  }

  if (isPartnerSandboxIsolatedRestaurant(input.restaurantId)) {
    const skipped = { stampChannel: true, reason: 'sandbox_partner_isolated' } as const;
    return { restaurant: skipped, admin: skipped };
  }

  if (!isOrderOpenForIncomingOrderWhatsapp(String(order.order_status))) {
    const closed = {
      stampChannel: true,
      reason: 'order_not_open_for_incoming_whatsapp',
    } as const;
    return { restaurant: closed, admin: closed };
  }

  if (Number(order.restaurant_id) !== input.restaurantId) {
    const mismatch = { stampChannel: false, reason: 'restaurant_ownership_mismatch' } as const;
    return { restaurant: mismatch, admin: mismatch };
  }

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(input.restaurantId) },
    select: { name: true },
  });
  const restaurantName = restaurant?.name?.trim() || 'Restaurant';
  const orderId = order.id.toString();
  const orderNumber = resolveOrderNumberForTemplate(order);

  let restaurantLeg: RestaurantNewOrderWhatsappDispatch;
  if (restaurantMasterOff) {
    restaurantLeg = interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: restaurantPanelOff
        ? 'restaurant_whatsapp_admin_disabled'
        : 'restaurant_new_order_disabled',
    });
  } else if (isWhatsappRestaurantNewOrderV3Enabled()) {
    restaurantLeg = await dispatchRestaurantV3({
      orderId,
      restaurantId: input.restaurantId,
      orderAmount: input.orderAmount,
      orderNumber,
      orderType: order.order_type,
      restaurantName,
    });
  } else {
    restaurantLeg = await notifyRestaurantNewOrderWhatsappV2(input);
  }

  const dropOffTown = await resolveDropOffTown(order);
  const adminLeg = await dispatchSuperAdmin({
    orderId,
    restaurantId: input.restaurantId,
    orderAmount: input.orderAmount,
    restaurantName,
    dropOffTown,
  });

  return { restaurant: restaurantLeg, admin: adminLeg };
}