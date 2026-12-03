import { getBusinessSettingFlag } from '../consumer/businessSettings';

/**
 * Pending order + server auto-complete after verified HYP payment (B1).
 * When disabled: new checkouts use legacy `order_checkout` flow only.
 * Does NOT affect payment reconciliation (stuck pending_payment / outbox / in-flight recovery).
 */
export async function isHypPendingOrderCheckoutEnabled(): Promise<boolean> {
  if (process.env.HYP_PENDING_ORDER_CHECKOUT === '0') return false;
  if (process.env.HYP_PENDING_ORDER_CHECKOUT === '1') return true;
  return getBusinessSettingFlag('hyp_pending_order_checkout');
}

/** Auto-complete legacy `order_checkout` paid rows without client place call. */
export async function isHypAutoCompleteCheckoutEnabled(): Promise<boolean> {
  if (process.env.HYP_AUTO_COMPLETE_CHECKOUT === '0') return false;
  if (process.env.HYP_AUTO_COMPLETE_CHECKOUT === '1') return true;
  return getBusinessSettingFlag('hyp_auto_complete_checkout');
}

export function isPaymentReconciliationWorkerEnabled(): boolean {
  if (process.env.HYP_PAYMENT_RECONCILIATION === '0') return false;
  return true;
}

export const PAYMENT_RECONCILE_INTERVAL_MS = 60_000;
export const POS_ACK_ALERT_AFTER_MS = 60_000;