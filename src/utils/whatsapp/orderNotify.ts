import { orders } from '@prisma/client';
import prisma from '../../config/database';
import { isWhatsappOrderEnabled, trackingUrlForOrder } from './config';
import { resolveWhatsappLocale } from './locale';
import { enqueueWhatsappMessage } from './messages';
import type { WhatsappMessageType } from './types';

function estDeliveryLabel(order: orders, locale: 'he' | 'en'): string {
  const cooking = order.processing_time?.toString().trim();
  if (cooking) {
    return locale === 'he' ? `כ־${cooking} דקות` : `About ${cooking} minutes`;
  }
  return locale === 'he' ? 'בקרוב' : 'Soon';
}

function cancelReason(order: orders, locale: 'he' | 'en'): string {
  const note = order.cancellation_reason?.trim() || order.cancellation_note?.trim();
  if (note) return note;
  const by = order.canceled_by?.trim();
  if (by === 'restaurant') {
    return locale === 'he' ? 'בוטל על ידי המסעדה' : 'Canceled by the restaurant';
  }
  if (by === 'admin') {
    return locale === 'he' ? 'בוטל על ידי התמיכה' : 'Canceled by support';
  }
  if (by === 'customer') {
    return locale === 'he' ? 'בוטל על ידי הלקוח' : 'Canceled by the customer';
  }
  if (by === 'deliveryman') {
    return locale === 'he' ? 'בוטל על ידי השליח' : 'Canceled by the driver';
  }
  return locale === 'he' ? 'ההזמנה בוטלה' : 'Order canceled';
}

function refundStatus(order: orders, locale: 'he' | 'en'): string {
  // Keep generic — detailed refunds vary by payment method
  if (order.order_status === 'refund_requested' || order.order_status === 'refunded') {
    return locale === 'he' ? 'בקשת החזר בטיפול' : 'Refund in progress';
  }
  if (order.payment_method === 'cash_on_delivery' || order.payment_method === 'cash') {
    return locale === 'he' ? 'אין חיוב — COD' : 'No charge — cash on delivery';
  }
  return locale === 'he' ? 'פרטי החזר יישלחו במידת הצורך' : 'Refund details if applicable';
}

/**
 * Fire transactional WhatsApp for order lifecycle. Idempotent per order + event.
 * Map:
 * - confirmed → order_confirmed (restaurant accepted / payment confirmed)
 * - handover | picked_up → out_for_delivery
 * - delivered → order_delivered
 * - canceled → order_cancelled
 */
export async function notifyOrderWhatsapp(orderInput: orders | bigint): Promise<void> {
  if (!isWhatsappOrderEnabled()) return;

  const order =
    typeof orderInput === 'bigint'
      ? await prisma.orders.findUnique({ where: { id: orderInput } })
      : orderInput;
  if (!order || order.is_guest || order.user_id == null) return;
  const { isPartnerSandboxIsolatedRestaurant } = await import('../pos/sandbox/partnerSandboxIsolation');
  if (isPartnerSandboxIsolatedRestaurant(order.restaurant_id != null ? Number(order.restaurant_id) : null)) {
    return;
  }

  const userId = Number(order.user_id);
  if (!Number.isFinite(userId)) return;

  const user = await prisma.users.findUnique({
    where: { id: BigInt(userId) },
    select: {
      id: true,
      phone: true,
      f_name: true,
      l_name: true,
      current_language_key: true,
    },
  });
  if (!user?.phone?.trim()) return;

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(Number(order.restaurant_id)) },
    select: { name: true },
  });

  const locale = resolveWhatsappLocale(user.current_language_key);
  const orderNo = order.id.toString();
  const restaurantName = restaurant?.name?.trim() || (locale === 'he' ? 'המסעדה' : 'Restaurant');
  const status = order.order_status;

  let messageType: WhatsappMessageType | null = null;
  let variables: Record<string, string> = {};

  if (status === 'confirmed') {
    messageType = 'order_confirmed';
    variables = {
      '1': orderNo,
      '2': restaurantName,
      '3': estDeliveryLabel(order, locale),
    };
  } else if (status === 'handover' || status === 'picked_up') {
    messageType = 'out_for_delivery';
    let driverName = locale === 'he' ? 'השליח' : 'Driver';
    let driverPhone = '-';
    if (order.delivery_man_id != null) {
      const dm = await prisma.delivery_men.findUnique({
        where: { id: BigInt(Number(order.delivery_man_id)) },
        select: { f_name: true, l_name: true, phone: true },
      });
      if (dm) {
        driverName = `${dm.f_name ?? ''} ${dm.l_name ?? ''}`.trim() || driverName;
        driverPhone = dm.phone?.trim() || driverPhone;
      }
    }
    variables = {
      '1': orderNo,
      '2': driverName,
      '3': driverPhone,
      '4': trackingUrlForOrder(order.id),
    };
  } else if (status === 'delivered') {
    messageType = 'order_delivered';
    variables = {
      '1': orderNo,
      '2': restaurantName,
    };
  } else if (status === 'canceled') {
    messageType = 'order_cancelled';
    variables = {
      '1': orderNo,
      '2': restaurantName,
      '3': cancelReason(order, locale),
      '4': refundStatus(order, locale),
    };
  }

  if (!messageType) return;

  await enqueueWhatsappMessage({
    messageType,
    locale,
    toPhone: user.phone,
    variables,
    idempotencyKey: `order:${order.id}:${messageType}`,
    userId: user.id,
    orderId: order.id,
    requireMarketingOptIn: false,
  });
}
