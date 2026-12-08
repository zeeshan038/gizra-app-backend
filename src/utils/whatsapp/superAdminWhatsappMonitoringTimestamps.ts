/**
 * Monitoring start timestamps for stuck-order / driver WhatsApp (flood prevention).
 * Pure — unit tested without DB.
 */

export function resolveStuckOrderMonitoringStartedAt(input: {
  prevAlertsEnabled: boolean;
  nextAlertsEnabled: boolean;
  existingStartedAt: Date | null;
  now: Date;
}): Date | null {
  if (!input.nextAlertsEnabled) return null;
  if (!input.prevAlertsEnabled && input.nextAlertsEnabled) return input.now;
  if (input.existingStartedAt) return input.existingStartedAt;
  return input.now;
}

export function resolveDriverWhatsappMonitoringStartedAt(input: {
  prevNotificationsEnabled: boolean;
  nextNotificationsEnabled: boolean;
  existingStartedAt: Date | null;
  now: Date;
}): Date | null {
  if (!input.nextNotificationsEnabled) return null;
  if (!input.prevNotificationsEnabled && input.nextNotificationsEnabled) return input.now;
  if (input.existingStartedAt) return input.existingStartedAt;
  return input.now;
}