import type { orders } from '@prisma/client';
import prisma from '../../config/database';
import {
  isWhatsappRestaurantOrderCancelledEnabled,
  isWhatsappSuperAdminOrderCancelledEnabled,
} from './config';
import {
  isRestaurantWhatsappPanelGloballyEnabled,
  loadRestaurantWhatsappOrderNotifySettings,
  loadSuperAdminWhatsappOrderNotifySettings,
} from './incomingOrderWhatsappSettings';
import {
  resolveOrderNumberForTemplate,
  whatsappIdempotencyKey,
} from './incomingOrderWhatsapp';
import { localizedOrderTypeLabel } from './orderTypeLabels';
import { enqueueWhatsappMessage } from './messages';
import {
  aggregateIncomingOrderWhatsappLeg,
  interpretRestaurantNewOrderWhatsappEnqueue,
  type RestaurantNewOrderWhatsappDispatch,
} from './restaurantNotify';
import {
  resolveCancellationReasonForTemplate,
  shouldSendRestaurantOrderCancelledWhatsapp,
  validateWhatsappTemplateVariables,
} from './orderCancellationWhatsappEligibility';
import type { WhatsappLocale } from './types';

const RESTAURANT_CANCEL_VAR_KEYS = ['1', '2', '3', '4', '5'] as const;
const SUPER_ADMIN_CANCEL_VAR_KEYS = ['1', '2', '3'] as const;

function formatIls(amount: number): string {
  const n = Number.isFinite(amount) ? amount : 0;
  return n.toFixed(2);
}

export function buildRestaurantOrderCancelledVariables(input: {
  orderNumber: string;
  orderAmount: number;
  orderType: string;
  cancellationReason: string;
  orderId: string;
  locale: WhatsappLocale;
}): Record<string, string> {
  return {
    '1': input.orderNumber,
    '2': formatIls(input.orderAmount),
    '3': localizedOrderTypeLabel(input.orderType, input.locale),
    '4': input.cancellationReason.slice(0, 500),
    '5': input.orderId,
  };
}

export function buildSuperAdminOrderCancelledVariables(input: {
  orderNumber: string;
  restaurantName: string;
  cancellationReason: string;
}): Record<string, string> {
  return {
    '1': input.orderNumber,
    '2': input.restaurantName.slice(0, 120),
    '3': input.cancellationReason.slice(0, 500),
  };
}

/**
 * Stamp pending fulfillment incoming-order WhatsApp legs so workers cannot send stale new-order alerts.
 */
export async function closeIncomingOrderWhatsappFulfillmentOnCancel(orderId: string): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    UPDATE order_fulfillment_outbox
    SET
      notify_whatsapp_restaurant_at = COALESCE(notify_whatsapp_restaurant_at, ${now}),
      notify_whatsapp_admin_at = COALESCE(notify_whatsapp_admin_at, ${now}),
      notify_whatsapp_at = COALESCE(notify_whatsapp_at, ${now}),
      updated_at = ${now}
    WHERE order_id = CAST(${orderId} AS numeric)
  `;
}

async function resolveRestaurantCancelRecipients(restaurantId: number): Promise<
  { phone: string; locale: WhatsappLocale }[]
> {
  const settings = await loadRestaurantWhatsappOrderNotifySettings(restaurantId);
  let recipients = settings?.enabled ? settings.recipients : [];

  if (!recipients.length) {
    const { resolveRestaurantPhoneForWhatsapp } = await import('./restaurantNotify');
    const fallback = await resolveRestaurantPhoneForWhatsapp(restaurantId);
    if (fallback.phone) {
      recipients = [{ phone: fallback.phone, locale: fallback.locale }];
    }
  }
  return recipients;
}

export type OrderCancellationWhatsappOptions = {
  expectedRestaurantId?: number;
};

export async function dispatchOrderCancellationWhatsapp(
  orderRow: orders,
  options?: OrderCancellationWhatsappOptions
): Promise<{
  restaurant: RestaurantNewOrderWhatsappDispatch;
  admin: RestaurantNewOrderWhatsappDispatch;
}> {
  const orderId = orderRow.id.toString();
  const restaurantId = Number(orderRow.restaurant_id);

  if (orderRow.order_status !== 'canceled') {
    const bad = { stampChannel: false, reason: 'order_not_canceled' } as const;
    return { restaurant: bad, admin: bad };
  }

  if (
    options?.expectedRestaurantId != null &&
    options.expectedRestaurantId !== restaurantId
  ) {
    const bad = { stampChannel: false, reason: 'restaurant_ownership_mismatch' } as const;
    return { restaurant: bad, admin: bad };
  }

  await closeIncomingOrderWhatsappFulfillmentOnCancel(orderId);

  const restaurantName =
    (
      await prisma.restaurants.findUnique({
        where: { id: BigInt(restaurantId) },
        select: { name: true },
      })
    )?.name?.trim() || 'Restaurant';

  const orderNumber = resolveOrderNumberForTemplate({
    id: orderRow.id,
    restaurant_order_ref: orderRow.restaurant_order_ref,
  });
  const orderAmount = Number(orderRow.order_amount);

  let restaurantLeg: RestaurantNewOrderWhatsappDispatch;
  if (!(await isRestaurantWhatsappPanelGloballyEnabled())) {
    restaurantLeg = interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'restaurant_whatsapp_admin_disabled',
    });
  } else if (!isWhatsappRestaurantOrderCancelledEnabled()) {
    restaurantLeg = interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'restaurant_order_cancelled_disabled',
    });
  } else if (
    !shouldSendRestaurantOrderCancelledWhatsapp({
      order_status: orderRow.order_status,
      payment_method: orderRow.payment_method,
      payment_status: orderRow.payment_status,
    })
  ) {
    restaurantLeg = interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'restaurant_cancel_ineligible_order',
    });
  } else {
    const recipients = await resolveRestaurantCancelRecipients(restaurantId);
    if (!recipients.length) {
      restaurantLeg = { stampChannel: false, reason: 'restaurant_phone_missing' };
    } else {
      const results: RestaurantNewOrderWhatsappDispatch[] = [];
      for (const recipient of recipients) {
        const reasonText = resolveCancellationReasonForTemplate(
          {
            cancellation_reason: orderRow.cancellation_reason,
            cancellation_note: orderRow.cancellation_note,
            canceled_by: orderRow.canceled_by,
          },
          recipient.locale
        );
        const variables = buildRestaurantOrderCancelledVariables({
          orderNumber,
          orderAmount,
          orderType: String(orderRow.order_type),
          cancellationReason: reasonText,
          orderId,
          locale: recipient.locale,
        });
        if (!validateWhatsappTemplateVariables(variables, RESTAURANT_CANCEL_VAR_KEYS)) {
          results.push({ stampChannel: false, reason: 'invalid_template_variables' });
          continue;
        }
        const result = await enqueueWhatsappMessage({
          messageType: 'restaurant_order_cancelled',
          locale: recipient.locale,
          toPhone: recipient.phone,
          variables,
          idempotencyKey: whatsappIdempotencyKey(
            'restaurant_order_cancelled',
            orderId,
            recipient.phone
          ),
          orderId: orderRow.id,
          requireMarketingOptIn: false,
        });
        results.push(interpretRestaurantNewOrderWhatsappEnqueue(result));
      }
      restaurantLeg = aggregateIncomingOrderWhatsappLeg(results);
    }
  }

  let adminLeg: RestaurantNewOrderWhatsappDispatch;
  if (!isWhatsappSuperAdminOrderCancelledEnabled()) {
    adminLeg = interpretRestaurantNewOrderWhatsappEnqueue({
      id: '0',
      status: 'skipped',
      skipped: 'super_admin_order_cancelled_disabled',
    });
  } else {
    const settings = await loadSuperAdminWhatsappOrderNotifySettings(true);
    if (!settings.enabled) {
      adminLeg = interpretRestaurantNewOrderWhatsappEnqueue({
        id: '0',
        status: 'skipped',
        skipped: 'super_admin_order_cancelled_disabled',
      });
    } else {
      const active = settings.recipients.filter((r) => r.enabled);
      if (!active.length) {
        adminLeg = { stampChannel: false, reason: 'super_admin_recipients_missing' };
      } else {
        const results: RestaurantNewOrderWhatsappDispatch[] = [];
        for (const recipient of active) {
          const reasonText = resolveCancellationReasonForTemplate(
            {
              cancellation_reason: orderRow.cancellation_reason,
              cancellation_note: orderRow.cancellation_note,
              canceled_by: orderRow.canceled_by,
            },
            recipient.locale
          );
          const variables = buildSuperAdminOrderCancelledVariables({
            orderNumber,
            restaurantName,
            cancellationReason: reasonText,
          });
          if (!validateWhatsappTemplateVariables(variables, SUPER_ADMIN_CANCEL_VAR_KEYS)) {
            results.push({ stampChannel: false, reason: 'invalid_template_variables' });
            continue;
          }
          const result = await enqueueWhatsappMessage({
            messageType: 'super_admin_order_cancelled',
            locale: recipient.locale,
            toPhone: recipient.phone,
            variables,
            idempotencyKey: whatsappIdempotencyKey(
              'super_admin_order_cancelled',
              orderId,
              recipient.phone
            ),
            orderId: orderRow.id,
            requireMarketingOptIn: false,
          });
          results.push(interpretRestaurantNewOrderWhatsappEnqueue(result));
        }
        adminLeg = aggregateIncomingOrderWhatsappLeg(results);
      }
    }
  }

  return { restaurant: restaurantLeg, admin: adminLeg };
}

/** Non-blocking hook after order cancel is committed to the database. */
export function triggerOrderCancellationWhatsappSafe(
  order: orders,
  options?: OrderCancellationWhatsappOptions
): void {
  void dispatchOrderCancellationWhatsapp(order, options).catch((e) => {
    console.error('[whatsapp] order cancellation dispatch failed (non-blocking)', e);
  });
}