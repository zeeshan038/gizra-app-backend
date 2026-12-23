import { orders } from '@prisma/client';
import prisma from '../../config/database';
import { getOrderRequestBroadcastTopics } from '../deliveryman/pushTopics';
import {
  evaluateDriverOrderRequestDispatch,
  logDriverPoolDispatchRejection,
  shouldDeduplicateDriverPoolBroadcast,
} from '../deliveryman/driverPoolDispatch';
import { isMarketplaceDeliveryPreorder } from '../order/marketplacePreorder';
import {
  sendFcmToDevice,
  sendFcmToTopic,
  trySendFcmToDevice,
  trySendFcmToTopic,
  type FcmAcceptanceResult,
  type FcmPushData,
  type FcmSendOptions,
} from './fcm';
import {
  ensureRestaurantOrderPushSetup,
  isPushNotificationEnabled,
  isVendorPushEnabled,
  vendorPushBlockReason,
} from './notificationSettings';
import { buildOrderStatusDescription } from './orderStatusMessage';
import { resolveFulfillmentCustomerPlacementStatus } from '../payment/notificationOutboxRollout';
import { sendOrderDeliveredSmsIfEnabled } from './sendOrderStatusSms';
import { persistUserNotification } from './persistUserNotification';
import { isRecipientPushOn } from './pushNotificationPreference';
import {
  cookingTimePushDescription,
  mapOrderCookingTimeForApi,
  parseCookingMinutes,
} from '../vendor/order/cookingTime';
import { vendorRestaurantMessageTopic } from '../vendor/pushTopics';
import { orderIdentityFcmFields } from '../order/orderIdentity';
import {
  fcmSendOptionsForPosVendorNewOrder,
  posVendorIncomingOrderEventId,
} from './posVendorFcm';
import { isPartnerSandboxIsolatedRestaurant } from '../pos/sandbox/partnerSandboxIsolation';

const ORDER_PUSH_TITLE = 'Order notification';

export type VendorPushTargets = {
  firebase_token?: string | null;
  fcm_token_web?: string | null;
};

function uniqueDeviceTokens(targets: VendorPushTargets): string[] {
  const mobile = targets.firebase_token?.trim();
  const web = targets.fcm_token_web?.trim();
  return [...new Set([mobile, web].filter(Boolean) as string[])];
}

/** Mobile POS (`firebase_token`) uses data-only FCM; web panel keeps notification+data. */
async function trySendPosVendorNewOrderToDevices(
  pushAllowed: boolean,
  targets: VendorPushTargets,
  payload: FcmPushData,
  mobileOptions: FcmSendOptions | undefined
): Promise<FcmAcceptanceResult[]> {
  const attempts: FcmAcceptanceResult[] = [];
  if (!pushAllowed) {
    return attempts;
  }
  const mobile = targets.firebase_token?.trim();
  const web = targets.fcm_token_web?.trim();
  if (mobile) {
    attempts.push(await trySendFcmToDevice(mobile, payload, mobileOptions));
  }
  if (web && web !== mobile) {
    attempts.push(await trySendFcmToDevice(web, payload, undefined));
  }
  return attempts;
}

async function pushToDeviceIfEnabled(
  enabled: boolean,
  token: string | null | undefined,
  data: FcmPushData
): Promise<void> {
  if (!enabled || !token?.trim()) return;
  try {
    await sendFcmToDevice(token, data);
  } catch (e) {
    console.error('[notify] FCM device send failed', e);
  }
}

async function loadOrderContext(order: orders) {
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { id: true, name: true, vendor_id: true, zone_id: true },
  });

  const [vendor, customer, guest, deliveryMan] = await Promise.all([
    restaurant?.vendor_id
      ? prisma.vendors.findUnique({
          where: { id: BigInt(Number(restaurant.vendor_id)) },
          select: {
            id: true,
            firebase_token: true,
            fcm_token_web: true,
            is_notification_on: true,
          },
        })
      : Promise.resolve(null),
    order.user_id && !order.is_guest
      ? prisma.users.findUnique({
          where: { id: BigInt(Number(order.user_id)) },
          select: {
            id: true,
            f_name: true,
            l_name: true,
            cm_firebase_token: true,
            current_language_key: true,
            is_notification_on: true,
          },
        })
      : Promise.resolve(null),
    order.user_id && order.is_guest
      ? prisma.guests.findUnique({
          where: { id: BigInt(Number(order.user_id)) },
          select: { id: true, fcm_token: true },
        })
      : Promise.resolve(null),
    order.delivery_man_id
      ? prisma.delivery_men.findUnique({
          where: { id: BigInt(Number(order.delivery_man_id)) },
          select: {
            id: true,
            f_name: true,
            l_name: true,
            fcm_token: true,
            is_notification_on: true,
          },
        })
      : Promise.resolve(null),
  ]);

  return { restaurant, vendor, customer, guest, deliveryMan };
}

/** Customer copy for handover on delivery orders matches “picked up / on the way”. */
function customerMessageStatus(order: orders): string {
  if (order.order_status === 'delivered' && order.delivery_man_id) {
    return 'delivery_boy_delivered';
  }
  if (order.order_type === 'delivery' && order.order_status === 'handover') {
    return 'picked_up';
  }
  return order.order_status;
}

/** Customer push for every meaningful status change (admin, vendor POS, driver). */
function shouldNotifyCustomerOrderStatus(order: orders): boolean {
  const silent = new Set(['pending', 'failed']);
  return !silent.has(order.order_status);
}

export function buildDriverOrderRequestFcm(order: orders): FcmPushData | null {
  const orderId = order.id.toString();
  const notifyStatuses = ['confirmed', 'processing', 'accepted', 'handover'];
  if (!notifyStatuses.includes(order.order_status)) {
    return null;
  }

  let description =
    order.order_status === 'handover'
      ? 'Your order is ready for pickup'
      : 'You have received an order';

  if (isMarketplaceDeliveryPreorder(order) && order.schedule_at) {
    const when = order.schedule_at.toISOString();
    description =
      order.order_status === 'handover'
        ? `Scheduled pickup ready — ${when}`
        : `Scheduled delivery — ${when}`;
  }

  return {
    title: ORDER_PUSH_TITLE,
    description,
    order_id: orderId,
    image: '',
    type: 'order_request',
    order_type: order.order_type,
    ...orderIdentityFcmFields(order),
  };
}

async function pushVendorFcmDevices(
  pushAllowed: boolean,
  restaurantId: number | null,
  targets: VendorPushTargets,
  data: FcmPushData
): Promise<void> {
  if (!pushAllowed) return;

  const payload: FcmPushData = {
    ...data,
    restaurant_id:
      data.restaurant_id != null && data.restaurant_id !== ''
        ? data.restaurant_id
        : restaurantId ?? undefined,
  };

  if (restaurantId != null) {
    const topic = vendorRestaurantMessageTopic(restaurantId);
    try {
      await sendFcmToTopic(topic, payload);
    } catch (e) {
      console.error('[notify] FCM restaurant panel topic send failed', e);
    }

    const tokens = uniqueDeviceTokens(targets);
    if (tokens.length === 0) {
      console.warn(
        `[notify] vendor POS has no device token — subscribe to FCM topic ${topic} (login data.fcm_topics) or PUT /api/vendor/fcm-token`
      );
    } else {
      await Promise.all(tokens.map((token) => pushToDeviceIfEnabled(true, token, payload)));
    }
    return;
  }

  const tokens = uniqueDeviceTokens(targets);
  if (tokens.length === 0) {
    console.warn('[notify] vendor push skipped (no restaurant_id and no device token)');
    return;
  }

  await Promise.all(tokens.map((token) => pushToDeviceIfEnabled(true, token, payload)));
}

async function notifyCustomerOrderStatus(
  order: orders,
  ctx: Awaited<ReturnType<typeof loadOrderContext>>,
  description: string
): Promise<void> {
  if (order.user_id == null) return;

  const userId = Number(order.user_id);
  if (!Number.isFinite(userId)) return;

  const token = order.is_guest ? ctx.guest?.fcm_token : ctx.customer?.cm_firebase_token;
  const recipientOn = order.is_guest ? true : ctx.customer?.is_notification_on;

  if (!order.is_guest && !ctx.customer) {
    console.warn(`[notify] customer push skipped order=${order.id} reason=user_not_found`);
    return;
  }

  const data: FcmPushData = {
    title: ORDER_PUSH_TITLE,
    description,
    order_id: order.id.toString(),
    image: '',
    type: 'order_status',
    order_status: order.order_status,
    order_type: order.order_type,
  };

  try {
    await persistUserNotification({ user_id: userId }, data);
  } catch (e) {
    console.error('[notify] failed to save customer user_notifications', e);
  }

  const enabled = await isPushNotificationEnabled('customer', 'customer_order_notification');
  if (!enabled) {
    console.warn(`[notify] customer push skipped order=${order.id} reason=settings_off`);
    return;
  }
  if (!isRecipientPushOn(recipientOn)) {
    console.warn(`[notify] customer push skipped order=${order.id} reason=user_toggle_off`);
    return;
  }
  if (!token?.trim()) {
    console.warn(
      `[notify] customer push skipped order=${order.id} reason=no_fcm_token — app must call PUT /api/consumer/update-firebase-token`
    );
    return;
  }

  await pushToDeviceIfEnabled(true, token, data);
}

/**
 * Fulfillment outbox only — initial incoming-order customer push (placement copy).
 * Does not run driver pool, vendor status legs, or lifecycle WhatsApp; status changes still use `sendOrderNotification`.
 */
export async function sendFulfillmentIncomingOrderCustomerNotification(
  orderInput: orders | bigint
): Promise<void> {
  const order =
    typeof orderInput === 'bigint'
      ? await prisma.orders.findUnique({ where: { id: orderInput } })
      : orderInput;
  if (!order) return;
  if (isPartnerSandboxIsolatedRestaurant(order.restaurant_id != null ? Number(order.restaurant_id) : null)) {
    console.info(`[notify] sandbox partner isolation skipped customer FCM order=${order.id}`);
    return;
  }

  const ctx = await loadOrderContext(order);
  const orderId = order.id.toString();
  const placementStatus = resolveFulfillmentCustomerPlacementStatus(order);

  const userName = ctx.customer
    ? `${ctx.customer.f_name ?? ''} ${ctx.customer.l_name ?? ''}`.trim()
    : '';

  const description = await buildOrderStatusDescription({
    status: placementStatus,
    lang: ctx.customer?.current_language_key,
    user_name: userName || undefined,
    restaurant_name: ctx.restaurant?.name ?? undefined,
    order_id: orderId,
  });

  await notifyCustomerOrderStatus(order, ctx, description);
}

async function notifyVendor(
  vendorId: number,
  restaurantId: number | null,
  targets: VendorPushTargets,
  data: FcmPushData,
  settingKey = 'restaurant_order_notification',
  recipientPushOn = true
): Promise<void> {
  try {
    await persistUserNotification({ vendor_id: vendorId }, data);
  } catch (e) {
    console.error('[notify] failed to save vendor user_notifications', e);
  }

  const enabled =
    restaurantId != null
      ? await isVendorPushEnabled(restaurantId, settingKey)
      : await isPushNotificationEnabled('restaurant', settingKey);

  if (!enabled) {
    const reason =
      restaurantId != null
        ? await vendorPushBlockReason(restaurantId, settingKey)
        : 'platform_notification_settings_off';
    console.warn(
      `[notify] vendor push skipped (notification settings off): vendor=${vendorId} key=${settingKey} reason=${reason ?? 'unknown'}`
    );
  } else if (uniqueDeviceTokens(targets).length === 0 && restaurantId == null) {
    console.warn(
      `[notify] vendor push skipped (no device token): vendor=${vendorId} — register via PUT /api/vendor/fcm-token`
    );
  }

  await pushVendorFcmDevices(
    enabled && isRecipientPushOn(recipientPushOn),
    restaurantId,
    targets,
    data
  );
}

async function notifyDeliveryMan(
  dmId: number,
  fcmToken: string | null | undefined,
  data: FcmPushData,
  recipientPushOn = true
): Promise<void> {
  try {
    await persistUserNotification({ delivery_man_id: dmId }, data);
  } catch (e) {
    console.error('[notify] failed to save delivery_man user_notifications', e);
  }

  const enabled = await isPushNotificationEnabled('deliveryman', 'deliveryman_order_notification');
  await pushToDeviceIfEnabled(
    enabled && isRecipientPushOn(recipientPushOn),
    fcmToken,
    data
  );
}

async function resolveOrderZoneId(order: orders): Promise<number | null> {
  if (order.zone_id != null) {
    const zid = Number(order.zone_id);
    if (Number.isFinite(zid)) return zid;
  }
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { zone_id: true },
  });
  if (restaurant?.zone_id == null) return null;
  const zid = Number(restaurant.zone_id);
  return Number.isFinite(zid) ? zid : null;
}

/** Driver pool FCM — topic broadcast (login subscriptions) plus per-device tokens when present. */
export async function persistOrderRequestForZoneDrivers(
  order: orders,
  data: FcmPushData
): Promise<void> {
  const topics = await getOrderRequestBroadcastTopics(order);
  if (topics.length === 0) {
    console.warn(`[notify] driver order_request skipped — no FCM topics order=${order.id}`);
    return;
  }

  const enabled = await isPushNotificationEnabled('deliveryman', 'deliveryman_order_notification');
  if (enabled) {
    await Promise.all(
      topics.map((topic) =>
        sendFcmToTopic(topic, data).catch((e) => {
          console.error('[notify] FCM topic send failed', e);
        })
      )
    );
  } else {
    console.warn(
      `[notify] driver topic push skipped (settings off) order=${order.id} topics=${topics.join(',')}`
    );
  }

  const zoneId = await resolveOrderZoneId(order);
  const restaurantId = Number(order.restaurant_id);
  const vehicleId =
    order.vehicle_id != null && Number.isFinite(Number(order.vehicle_id))
      ? Number(order.vehicle_id)
      : null;

  const zoneDrivers =
    zoneId != null
      ? await prisma.delivery_men.findMany({
          where: {
            zone_id: zoneId,
            application_status: 'approved',
            status: true,
            type: 'zone_wise',
            ...(vehicleId != null ? { vehicle_id: vehicleId } : {}),
          },
          select: { id: true, fcm_token: true, is_notification_on: true },
        })
      : [];

  const restaurantDrivers = Number.isFinite(restaurantId)
    ? await prisma.delivery_men.findMany({
        where: {
          restaurant_id: restaurantId,
          application_status: 'approved',
          status: true,
          type: 'restaurant_wise',
        },
        select: { id: true, fcm_token: true, is_notification_on: true },
      })
    : [];

  const seen = new Set<number>();
  for (const dm of [...zoneDrivers, ...restaurantDrivers]) {
    const id = Number(dm.id);
    if (seen.has(id)) continue;
    seen.add(id);
    await notifyDeliveryMan(Number(dm.id), dm.fcm_token, data, dm.is_notification_on);
  }

  const { triggerDriverOrderRequestWhatsappForPoolSafe } = await import(
    '../whatsapp/driverOrderRequestWhatsapp'
  );
  triggerDriverOrderRequestWhatsappForPoolSafe(order);
}

/**
 * Mirrors legacy `Helpers::send_order_notification` — persists every push to `user_notifications`
 * and sends FCM when notification settings + device tokens allow.
 */
export async function sendOrderNotification(orderInput: orders | bigint): Promise<void> {
  const order =
    typeof orderInput === 'bigint'
      ? await prisma.orders.findUnique({ where: { id: orderInput } })
      : orderInput;
  if (!order) return;
  if (isPartnerSandboxIsolatedRestaurant(order.restaurant_id != null ? Number(order.restaurant_id) : null)) {
    console.info(`[notify] sandbox partner isolation skipped order lifecycle side effects order=${order.id}`);
    return;
  }

  const ctx = await loadOrderContext(order);
  const orderId = order.id.toString();

  const notifyStatus = customerMessageStatus(order);

  const userName = ctx.customer
    ? `${ctx.customer.f_name ?? ''} ${ctx.customer.l_name ?? ''}`.trim()
    : '';

  const description = await buildOrderStatusDescription({
    status: notifyStatus,
    lang: ctx.customer?.current_language_key,
    user_name: userName || undefined,
    restaurant_name: ctx.restaurant?.name ?? undefined,
    order_id: orderId,
  });

  if (shouldNotifyCustomerOrderStatus(order)) {
    await notifyCustomerOrderStatus(order, ctx, description);
  }

  try {
    await sendOrderDeliveredSmsIfEnabled(order, notifyStatus);
  } catch (e) {
    console.error('[notify] order delivered SMS failed', e);
  }

  try {
    const { notifyOrderWhatsapp } = await import('../whatsapp/orderNotify');
    await notifyOrderWhatsapp(order);
  } catch (e) {
    console.error('[notify] WhatsApp order message failed', e);
  }

  if (order.order_status === 'delivered') {
    try {
      const { scheduleAppStoreReviewWhatsapp } = await import('../whatsapp/appStoreReviewWhatsapp');
      await scheduleAppStoreReviewWhatsapp(order);
    } catch (e) {
      console.error('[notify] app store review WhatsApp schedule failed', e);
    }
  }

  const vendorId = ctx.restaurant?.vendor_id != null ? Number(ctx.restaurant.vendor_id) : null;
  const restaurantId = ctx.restaurant?.id != null ? Number(ctx.restaurant.id) : null;
  const vendorTargets: VendorPushTargets = {
    firebase_token: ctx.vendor?.firebase_token,
    fcm_token_web: ctx.vendor?.fcm_token_web,
  };

  if (vendorId != null && order.order_status === 'picked_up') {
    const vendorData: FcmPushData = {
      title: ORDER_PUSH_TITLE,
      description,
      order_id: orderId,
      restaurant_id: restaurantId ?? undefined,
      image: '',
      type: 'order_status',
      order_status: order.order_status,
    };
    await notifyVendor(
      vendorId,
      restaurantId,
      vendorTargets,
      vendorData,
      'restaurant_order_notification',
      ctx.vendor?.is_notification_on
    );
  }

  if (
    vendorId != null &&
    order.delivery_man_id != null &&
    order.order_status === 'accepted'
  ) {
    const dmName = ctx.deliveryMan
      ? `${ctx.deliveryMan.f_name ?? ''} ${ctx.deliveryMan.l_name ?? ''}`.trim()
      : '';
    const vendorDescription = dmName
      ? `${dmName} accepted the delivery request — Order ID: ${orderId}`
      : `A delivery partner accepted the order request — Order ID: ${orderId}`;
    const vendorData: FcmPushData = {
      title: ORDER_PUSH_TITLE,
      description: vendorDescription,
      order_id: orderId,
      restaurant_id: restaurantId ?? undefined,
      image: '',
      type: 'order_status',
      order_status: order.order_status,
    };
    await notifyVendor(
      vendorId,
      restaurantId,
      vendorTargets,
      vendorData,
      'restaurant_order_notification',
      ctx.vendor?.is_notification_on
    );
  }

  const poolEvaluation = await evaluateDriverOrderRequestDispatch(order);
  if (!poolEvaluation.ok) {
    logDriverPoolDispatchRejection(order, poolEvaluation.reason, poolEvaluation.detail);
  } else {
    const poolPush = buildDriverOrderRequestFcm(order);
    if (poolPush) {
      if (!shouldDeduplicateDriverPoolBroadcast(order)) {
        await persistOrderRequestForZoneDrivers(order, poolPush);
        if (isMarketplaceDeliveryPreorder(order)) {
          await prisma.orders.update({
            where: { id: order.id },
            data: { driver_broadcast_sent_at: new Date(), updated_at: new Date() },
          });
        }
      }
    }
  }

  if (ctx.deliveryMan && order.order_status === 'handover') {
    const dmData: FcmPushData = {
      title: ORDER_PUSH_TITLE,
      description: 'Your order is ready for pickup',
      order_id: orderId,
      image: '',
      type: 'order_status',
      order_status: order.order_status,
    };
    await notifyDeliveryMan(
      Number(ctx.deliveryMan.id),
      ctx.deliveryMan.fcm_token,
      dmData,
      ctx.deliveryMan.is_notification_on
    );
  }

  if (ctx.deliveryMan && order.order_status === 'processing') {
    const cooking = mapOrderCookingTimeForApi(order);
    const minutes = parseCookingMinutes(order.processing_time);
    const dmData: FcmPushData = {
      title: ORDER_PUSH_TITLE,
      description: cookingTimePushDescription(minutes),
      order_id: orderId,
      image: '',
      type: 'order_status',
      order_status: order.order_status,
      order_type: order.order_type,
      processing_time: cooking.processing_time ?? undefined,
      cooking_time_minutes:
        cooking.cooking_time_minutes != null
          ? String(cooking.cooking_time_minutes)
          : undefined,
    };
    await notifyDeliveryMan(
      Number(ctx.deliveryMan.id),
      ctx.deliveryMan.fcm_token,
      dmData,
      ctx.deliveryMan.is_notification_on
    );
  }
}

export type VendorNewOrderFcmDeliveryVia =
  | 'intentional_skip'
  | 'firebase_topic'
  | 'firebase_device'
  | 'firebase_topic_and_device'
  | 'none';

export type VendorNewOrderFcmDiagnostics = {
  topicAccepted: boolean;
  topicReason?: string;
  deviceAcceptedCount: number;
  deviceAttemptedCount: number;
  /**
   * Firebase API acceptance — topic success does not guarantee device UI without subscription.
   */
  deliveryVia: VendorNewOrderFcmDeliveryVia;
};

export type VendorNewOrderFcmDispatch = {
  stampChannel: boolean;
  reason?: string;
  diagnostics?: VendorNewOrderFcmDiagnostics;
};

export function buildVendorNewOrderFcmDiagnostics(input: {
  pushAllowed: boolean;
  topicAttempt: FcmAcceptanceResult | null;
  deviceAttempts: FcmAcceptanceResult[];
}): VendorNewOrderFcmDiagnostics {
  const topicAccepted = input.topicAttempt?.accepted === true;
  const deviceAcceptedCount = input.deviceAttempts.filter((a) => a.accepted).length;
  const deviceAttemptedCount = input.deviceAttempts.length;

  if (!input.pushAllowed) {
    return {
      topicAccepted: false,
      deviceAcceptedCount: 0,
      deviceAttemptedCount: 0,
      deliveryVia: 'intentional_skip',
    };
  }

  let deliveryVia: VendorNewOrderFcmDeliveryVia = 'none';
  if (topicAccepted && deviceAcceptedCount > 0) {
    deliveryVia = 'firebase_topic_and_device';
  } else if (topicAccepted) {
    deliveryVia = 'firebase_topic';
  } else if (deviceAcceptedCount > 0) {
    deliveryVia = 'firebase_device';
  }

  return {
    topicAccepted,
    topicReason: input.topicAttempt?.reason,
    deviceAcceptedCount,
    deviceAttemptedCount,
    deliveryVia,
  };
}

export async function vendorNewOrderInboxExists(
  vendorId: number,
  orderId: string,
  inboxType: 'new_order' | 'scheduled_order'
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ one: number }>>`
    SELECT 1 AS one FROM user_notifications
    WHERE vendor_id = CAST(${vendorId} AS numeric)
      AND data IS NOT NULL
      AND (data::jsonb->>'order_id') = ${orderId}
      AND (data::jsonb->>'type') = ${inboxType}
    LIMIT 1
  `;
  return rows.length > 0;
}

/** Operational new-order FCM — topic and/or device must be accepted by Firebase. */
export function interpretVendorNewOrderFcmAttempts(input: {
  pushAllowed: boolean;
  topicAttempt: FcmAcceptanceResult | null;
  deviceAttempts: FcmAcceptanceResult[];
  hadDeviceTokens: boolean;
}): VendorNewOrderFcmDispatch {
  if (!input.pushAllowed) {
    return { stampChannel: true, reason: 'vendor_push_disabled' };
  }

  const topicOk = input.topicAttempt?.accepted === true;
  const anyDeviceOk = input.deviceAttempts.some((a) => a.accepted);
  if (topicOk || anyDeviceOk) {
    return { stampChannel: true };
  }

  const reasons = [
    input.topicAttempt?.reason,
    ...input.deviceAttempts.map((a) => a.reason),
  ].filter(Boolean) as string[];

  if (reasons.includes('fcm_not_configured')) {
    return { stampChannel: false, reason: 'fcm_not_configured' };
  }

  if (!input.hadDeviceTokens && input.topicAttempt && !input.topicAttempt.accepted) {
    return { stampChannel: false, reason: 'fcm_topic_not_accepted_no_device_tokens' };
  }

  if (input.hadDeviceTokens) {
    return { stampChannel: false, reason: 'fcm_all_targets_rejected' };
  }

  return { stampChannel: false, reason: 'fcm_not_delivered' };
}

/** Vendor new-order row (place order) — kept for explicit new_order type in inbox. */
export async function persistAndPushVendorNewOrder(input: {
  order_id: string;
  vendor_id: number;
  restaurant_id: number;
  order_type: string;
  scheduled?: boolean;
  schedule_at?: string | null;
  reminder_description?: string;
  vendorTokens?: VendorPushTargets;
  recipientPushOn?: boolean;
}): Promise<VendorNewOrderFcmDispatch> {
  if (isPartnerSandboxIsolatedRestaurant(input.restaurant_id)) {
    console.info(
      `[notify] sandbox partner isolation skipped vendor FCM order=${input.order_id} restaurant=${input.restaurant_id}`
    );
    return { stampChannel: true, reason: 'sandbox_partner_isolated' };
  }
  await ensureRestaurantOrderPushSetup(input.restaurant_id);
  const scheduleSuffix =
    input.scheduled && input.schedule_at
      ? ` (scheduled ${input.schedule_at})`
      : input.scheduled
        ? ' (scheduled)'
        : '';
  const fcmType = input.scheduled ? 'scheduled_order' : 'new_order';
  const event_id = posVendorIncomingOrderEventId({
    restaurant_id: input.restaurant_id,
    order_id: input.order_id,
    fcm_type: fcmType,
    reminder: Boolean(input.reminder_description),
  });
  const data: FcmPushData = {
    title: input.reminder_description ? 'Scheduled order soon' : 'New order',
    description:
      input.reminder_description ??
      `New order received — Order ID: ${input.order_id}${scheduleSuffix}`,
    order_id: input.order_id,
    restaurant_id: input.restaurant_id,
    image: '',
    type: fcmType,
    order_type: input.order_type,
    event_id,
  };
  const posFcmOptions = fcmSendOptionsForPosVendorNewOrder(fcmType);

  const inboxType = data.type === 'scheduled_order' ? 'scheduled_order' : 'new_order';
  try {
    const inboxExists = await vendorNewOrderInboxExists(
      input.vendor_id,
      input.order_id,
      inboxType
    );
    if (!inboxExists) {
      await persistUserNotification({ vendor_id: input.vendor_id }, data);
    }
  } catch (e) {
    console.error('[notify] failed to save vendor user_notifications', e);
  }

  let targets: VendorPushTargets = input.vendorTokens ?? {};
  if (uniqueDeviceTokens(targets).length === 0) {
    const vendor = await prisma.vendors.findUnique({
      where: { id: BigInt(input.vendor_id) },
      select: { firebase_token: true, fcm_token_web: true },
    });
    targets = {
      firebase_token: vendor?.firebase_token,
      fcm_token_web: vendor?.fcm_token_web,
    };
  }

  // Operational new-order alert — do not gate on admin notification_settings (restaurant row is often `disable` while driver/customer are `active`).
  const pushAllowed = isRecipientPushOn(input.recipientPushOn ?? true);
  if (!pushAllowed) {
    console.warn(`[notify] vendor new_order FCM skipped — vendor is_notification_on=false id=${input.vendor_id}`);
  }

  const tokens = uniqueDeviceTokens(targets);
  console.log(
    `[notify] vendor new_order FCM order=${input.order_id} restaurant=${input.restaurant_id} tokens=${tokens.length} push=${pushAllowed}`
  );

  const payload: FcmPushData = {
    ...data,
    restaurant_id: input.restaurant_id,
  };

  let topicAttempt: FcmAcceptanceResult | null = null;
  const deviceAttempts: FcmAcceptanceResult[] = [];

  if (pushAllowed) {
    if (input.restaurant_id != null) {
      const topic = vendorRestaurantMessageTopic(input.restaurant_id);
      topicAttempt = await trySendFcmToTopic(topic, payload, posFcmOptions);
      if (tokens.length === 0) {
        console.warn(
          `[notify] vendor POS has no device token — subscribe to FCM topic ${topic} (login data.fcm_topics) or PUT /api/vendor/fcm-token`
        );
      }
    }
    deviceAttempts.push(
      ...(await trySendPosVendorNewOrderToDevices(pushAllowed, targets, payload, posFcmOptions))
    );
  }

  const dispatch = interpretVendorNewOrderFcmAttempts({
    pushAllowed,
    topicAttempt,
    deviceAttempts,
    hadDeviceTokens: tokens.length > 0,
  });

  const diagnostics = buildVendorNewOrderFcmDiagnostics({
    pushAllowed,
    topicAttempt,
    deviceAttempts,
  });

  if (!dispatch.stampChannel) {
    console.error(
      `[notify] vendor new_order FCM not accepted order=${input.order_id} reason=${dispatch.reason ?? 'unknown'} delivery_via=${diagnostics.deliveryVia} topic=${diagnostics.topicAccepted} devices=${diagnostics.deviceAcceptedCount}/${diagnostics.deviceAttemptedCount}`
    );
  }

  return { ...dispatch, diagnostics };
}
