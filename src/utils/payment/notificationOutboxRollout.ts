import type { orders } from '@prisma/client';
import { getBusinessSetting } from '../consumer/businessSettings';

export const NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV = 'NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_AT';
export const NOTIFICATION_OUTBOX_ROLLOUT_SETTING_KEY = 'notification_outbox_rollout_cutoff_at';

/** Fresh placement / payment-activation dispatches (not reconciliation worker replays). */
export const IMMEDIATE_OUTBOX_DISPATCH_GRACE_MS = 5 * 60 * 1000;

export type FulfillmentOutboxDispatchSource = 'reconciliation_worker' | 'immediate';

export type NotificationRolloutBlockReason =
  | 'before_rollout_cutoff'
  | 'rollout_cutoff_missing'
  | 'rollout_cutoff_missing_stale_order';

const SETTING_CACHE_MS = 60_000;
let cachedSettingCutoff: { at: number; value: Date | null } | null = null;
let loggedMissingCutoff = false;

function parseCutoffIso(raw: string): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

/** Env override (deploy / local) — takes precedence over business_settings. */
export function getNotificationOutboxRolloutCutoffFromEnv(): Date | null {
  const raw = process.env[NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV];
  if (!raw?.trim()) return null;
  return parseCutoffIso(raw);
}

async function getNotificationOutboxRolloutCutoffFromSettings(): Promise<Date | null> {
  const now = Date.now();
  if (cachedSettingCutoff && now - cachedSettingCutoff.at < SETTING_CACHE_MS) {
    return cachedSettingCutoff.value;
  }
  const raw = await getBusinessSetting(NOTIFICATION_OUTBOX_ROLLOUT_SETTING_KEY);
  const value = raw ? parseCutoffIso(raw) : null;
  cachedSettingCutoff = { at: now, value };
  return value;
}

/** Persistent rollout cutoff (env → DB business setting). */
export async function getNotificationOutboxRolloutCutoff(): Promise<Date | null> {
  const fromEnv = getNotificationOutboxRolloutCutoffFromEnv();
  if (fromEnv) return fromEnv;
  return getNotificationOutboxRolloutCutoffFromSettings();
}

export function isNotificationOutboxRecoveryAllowed(
  cutoff: Date | null
): cutoff is Date {
  return cutoff instanceof Date && Number.isFinite(cutoff.getTime());
}

export function logNotificationOutboxRolloutCutoffMissingOnce(): void {
  if (loggedMissingCutoff) return;
  loggedMissingCutoff = true;
  console.warn(
    `[fulfillment] ${NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_ENV} or business_settings.${NOTIFICATION_OUTBOX_ROLLOUT_SETTING_KEY} is not set — ` +
      'skipping notification outbox worker/recovery (HYP payment recovery still runs). ' +
      'Apply migration 20261207240000_notification_outbox_rollout_cutoff or set the env var.'
  );
}

/** Clears in-process settings cache (tests). */
export function resetNotificationOutboxRolloutSettingCache(): void {
  cachedSettingCutoff = null;
  loggedMissingCutoff = false;
}

export type OrderRolloutAnchorInput = {
  confirmed: Date | null;
  created_at: Date | null;
};

/** When the order entered the marketplace confirmed stream (confirmed timestamp, else created_at). */
export function orderNotificationRolloutAnchor(order: OrderRolloutAnchorInput): Date {
  if (order.confirmed) return order.confirmed;
  if (order.created_at) return order.created_at;
  return new Date(0);
}

export function evaluateNotificationOutboxRolloutSync(
  order: OrderRolloutAnchorInput,
  cutoff: Date | null,
  source: FulfillmentOutboxDispatchSource
): { eligible: boolean; anchor: Date; reason?: NotificationRolloutBlockReason } {
  const anchor = orderNotificationRolloutAnchor(order);

  if (!isNotificationOutboxRecoveryAllowed(cutoff)) {
    if (source === 'reconciliation_worker') {
      return { eligible: false, anchor, reason: 'rollout_cutoff_missing' };
    }
    if (anchor.getTime() < Date.now() - IMMEDIATE_OUTBOX_DISPATCH_GRACE_MS) {
      return { eligible: false, anchor, reason: 'rollout_cutoff_missing_stale_order' };
    }
    return { eligible: true, anchor };
  }

  if (anchor.getTime() < cutoff.getTime()) {
    return { eligible: false, anchor, reason: 'before_rollout_cutoff' };
  }
  return { eligible: true, anchor };
}

/** @deprecated Prefer evaluateNotificationOutboxRolloutSync with explicit source. */
export function isOrderWithinNotificationOutboxRolloutSync(
  order: OrderRolloutAnchorInput,
  cutoff: Date | null
): boolean {
  return evaluateNotificationOutboxRolloutSync(order, cutoff, 'reconciliation_worker').eligible;
}

export async function isOrderWithinNotificationOutboxRollout(
  order: OrderRolloutAnchorInput
): Promise<boolean> {
  const cutoff = await getNotificationOutboxRolloutCutoff();
  return evaluateNotificationOutboxRolloutSync(order, cutoff, 'reconciliation_worker').eligible;
}

export type NotificationOutboxRolloutEvaluation = {
  eligible: boolean;
  cutoff: Date | null;
  anchor: Date;
  reason?: NotificationRolloutBlockReason;
};

export async function evaluateNotificationOutboxRolloutForOrder(
  order: OrderRolloutAnchorInput,
  source: FulfillmentOutboxDispatchSource = 'reconciliation_worker'
): Promise<NotificationOutboxRolloutEvaluation> {
  const cutoff = await getNotificationOutboxRolloutCutoff();
  const evaluated = evaluateNotificationOutboxRolloutSync(order, cutoff, source);
  return {
    eligible: evaluated.eligible,
    cutoff,
    anchor: evaluated.anchor,
    reason: evaluated.reason,
  };
}

export type OrderForPlacementStatus = Pick<orders, 'order_status'>;

const INCOMING_CUSTOMER_COPY_STATUSES = new Set([
  'confirmed',
  'processing',
  'accepted',
  'pending',
]);

/**
 * Fulfillment outbox customer leg only — never use late lifecycle status (handover, delivered, …).
 */
export function resolveFulfillmentCustomerPlacementStatus(
  order: OrderForPlacementStatus
): string {
  const status = String(order.order_status ?? '').trim();
  if (INCOMING_CUSTOMER_COPY_STATUSES.has(status)) {
    return status === 'pending' ? 'confirmed' : status;
  }
  return 'confirmed';
}