import type { orders } from '@prisma/client';
import { getBusinessSettingFlag } from '../../consumer/businessSettings';
import { notPosWhere } from '../../vendor/order/query';

/** Same rules as `getAdminNewOrderAlert` per-order eligibility (not schedule-window gated). */
export function isOrderEligibleForAdminIncomingNotification(
  order: Pick<orders, 'checked' | 'payment_method' | 'order_status' | 'order_type' | 'is_manual_dispatch'>
): boolean {
  if (order.checked) return false;
  if (order.order_type === 'pos') return false;
  if (order.is_manual_dispatch) return false;
  if (order.payment_method === 'digital_payment' && order.order_status === 'pending') {
    return false;
  }
  return true;
}

export function adminIncomingOrderEventId(orderId: string | bigint): string {
  return `admin_incoming_order:${typeof orderId === 'bigint' ? orderId.toString() : orderId}`;
}

export async function isAdminOrderNotificationGloballyEnabled(): Promise<boolean> {
  return getBusinessSettingFlag('admin_order_notification');
}

/** Prisma where for bulk alert / recovery lists. */
export function adminUncheckedAlertWhere() {
  return {
    checked: false,
    ...notPosWhere,
    is_manual_dispatch: false,
    OR: [
      { payment_method: { not: 'digital_payment' } },
      { order_status: { not: 'pending' } },
    ],
  };
}