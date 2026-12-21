/**
 * POS vendor new-order FCM helpers (topic + device); not used for customer/driver pushes.
 */

const POS_NEW_ORDER_DATA_ONLY_ENV = 'POS_FCM_NEW_ORDER_DATA_ONLY';

/** Stable dedup key across FCM topic, FCM device, and Socket.IO `new_order`. */
export function posVendorIncomingOrderEventId(input: {
  restaurant_id: number;
  order_id: string;
  fcm_type: 'new_order' | 'scheduled_order';
  reminder?: boolean;
}): string {
  const variant = input.reminder ? 'scheduled_reminder' : input.fcm_type;
  return `pos:${input.restaurant_id}:${variant}:${input.order_id}`;
}

export function isPosVendorNewOrderFcmType(type: string): type is 'new_order' | 'scheduled_order' {
  return type === 'new_order' || type === 'scheduled_order';
}

/**
 * POS new_order / scheduled_order FCM is data-only (high priority) by default so Android
 * runs the Dart background handler (kitchen alarm). Set `POS_FCM_NEW_ORDER_DATA_ONLY=0` for legacy hybrid.
 */
export function isPosNewOrderFcmDataOnlyEnabled(): boolean {
  const raw = process.env[POS_NEW_ORDER_DATA_ONLY_ENV]?.trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no') {
    return false;
  }
  return true;
}

export function fcmSendOptionsForPosVendorNewOrder(fcmType: string): { dataOnly: boolean } | undefined {
  if (!isPosVendorNewOrderFcmType(fcmType) || !isPosNewOrderFcmDataOnlyEnabled()) {
    return undefined;
  }
  return { dataOnly: true };
}