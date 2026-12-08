import type { FulfillmentChannelTimestamps } from './fulfillmentChannelDispatch';

/**
 * Pre–`notify_customer_order_at` semantics (fulfillmentChannelDispatch):
 * `notify_fcm_at` was stamped only after `runFcmChannel` finished, which always called
 * `sendOrderNotification` in the same try block as vendor FCM (customer before vendor-failure split).
 * Therefore a non-null `notify_fcm_at` means the bundled customer leg already ran.
 *
 * Do not treat `notify_socket_at` / `status=completed` alone as evidence — customer ran only via the FCM try.
 */
export function legacyBundledCustomerLegDispatched(notify_fcm_at: Date | null): boolean {
  return notify_fcm_at != null;
}

export type LegacyOutboxRowForCustomerLeg = {
  status: string;
  completed_at: Date | null;
  notify_fcm_at: Date | null;
  notify_customer_order_at: Date | null;
};

export type LegacyCustomerLegResolution = {
  notify_customer_order_at: Date | null;
  /** Safe to persist notify_customer_order_at := notify_fcm_at (idempotent). */
  shouldBackfillCustomerLeg: boolean;
};

export function resolveLegacyOutboxCustomerLeg(
  row: LegacyOutboxRowForCustomerLeg
): LegacyCustomerLegResolution {
  if (row.notify_customer_order_at != null) {
    return {
      notify_customer_order_at: row.notify_customer_order_at,
      shouldBackfillCustomerLeg: false,
    };
  }
  if (!legacyBundledCustomerLegDispatched(row.notify_fcm_at)) {
    return { notify_customer_order_at: null, shouldBackfillCustomerLeg: false };
  }
  return {
    notify_customer_order_at: row.notify_fcm_at,
    shouldBackfillCustomerLeg: true,
  };
}

/** Completed rows must never re-enter channel dispatch. */
export function isOutboxDispatchClosed(row: {
  status: string;
  completed_at: Date | null;
}): boolean {
  return row.status === 'completed' && row.completed_at != null;
}

export function applyLegacyCustomerLegToChannels(
  channels: FulfillmentChannelTimestamps,
  legacy: LegacyCustomerLegResolution
): FulfillmentChannelTimestamps {
  if (legacy.notify_customer_order_at == null) {
    return channels;
  }
  return {
    ...channels,
    notify_customer_order_at: legacy.notify_customer_order_at,
  };
}