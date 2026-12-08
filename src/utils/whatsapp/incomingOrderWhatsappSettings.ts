import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import {
  isWhatsappDriverNewOrderEnabled,
  isWhatsappRestaurantDailySalesEnabled,
  isWhatsappRestaurantNewOrderEnabled,
  isWhatsappRestaurantOrderCancelledEnabled,
  isWhatsappSuperAdminNewOrderEnabled,
  isWhatsappSuperAdminStuckOrderEnabled,
} from './config';
import { normalizePhoneE164 } from './phone';
import {
  resolveDriverWhatsappMonitoringStartedAt,
  resolveStuckOrderMonitoringStartedAt,
} from './superAdminWhatsappMonitoringTimestamps';
import type { WhatsappLocale } from './types';

export type RestaurantWhatsappOrderNotifySettings = {
  enabled: boolean;
  recipients: Array<{ phone: string; locale: WhatsappLocale }>;
};

export type SuperAdminWhatsappRecipient = {
  phone: string;
  locale: WhatsappLocale;
  enabled: boolean;
};

export type SuperAdminStuckOrderNotifySettings = {
  envEnabled: boolean;
  alertsEnabled: boolean;
  restaurantConfirmPendingMinutes: number;
  driverUnassignedMinutes: number;
  monitoringStartedAt: Date | null;
};

export type SuperAdminDriverWhatsappNotifySettings = {
  envEnabled: boolean;
  notificationsEnabled: boolean;
  notificationsStartedAt: Date | null;
};

export type SuperAdminRestaurantWhatsappNotifySettings = {
  envNewOrderEnabled: boolean;
  envOrderCancelledEnabled: boolean;
  envDailySalesEnabled: boolean;
  /** Stored panel toggle (default true when unset). */
  panelEnabled: boolean;
};

export type SuperAdminWhatsappOrderNotifySettings = {
  enabled: boolean;
  envEnabled: boolean;
  recipients: SuperAdminWhatsappRecipient[];
  stuckOrder: SuperAdminStuckOrderNotifySettings;
  driverWhatsapp: SuperAdminDriverWhatsappNotifySettings;
  restaurantWhatsapp: SuperAdminRestaurantWhatsappNotifySettings;
};

function parseLocale(raw: string | null | undefined): WhatsappLocale {
  const v = String(raw ?? 'he').trim().toLowerCase();
  return v.startsWith('en') ? 'en' : 'he';
}

export function normalizeWhatsappLocale(raw: string | null | undefined): WhatsappLocale {
  return parseLocale(raw);
}

function clampMinutes(n: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback;
  const v = Math.floor(n);
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

export type LoadSuperAdminWhatsappSettingsInput =
  | boolean
  | {
      newOrderEnvEnabled?: boolean;
      stuckOrderEnvEnabled?: boolean;
    };

function resolveLoadEnvFlags(input?: LoadSuperAdminWhatsappSettingsInput): {
  newOrderEnvEnabled: boolean;
  stuckOrderEnvEnabled: boolean;
} {
  if (typeof input === 'boolean') {
    return {
      newOrderEnvEnabled: input,
      stuckOrderEnvEnabled: isWhatsappSuperAdminStuckOrderEnabled(),
    };
  }
  return {
    newOrderEnvEnabled: input?.newOrderEnvEnabled ?? isWhatsappSuperAdminNewOrderEnabled(),
    stuckOrderEnvEnabled: input?.stuckOrderEnvEnabled ?? isWhatsappSuperAdminStuckOrderEnabled(),
  };
}

export async function loadRestaurantWhatsappOrderNotifySettings(
  restaurantId: number
): Promise<RestaurantWhatsappOrderNotifySettings | null> {
  const row = await prisma.restaurant_whatsapp_order_notify.findUnique({
    where: { restaurant_id: new Prisma.Decimal(restaurantId) },
  });
  if (!row) return null;
  if (!row.enabled) {
    return { enabled: false, recipients: [] };
  }
  const recipients: RestaurantWhatsappOrderNotifySettings['recipients'] = [];
  const p1 = normalizePhoneE164(row.phone_primary);
  if (p1) recipients.push({ phone: p1, locale: parseLocale(row.locale_primary) });
  const p2 = normalizePhoneE164(row.phone_secondary);
  if (p2 && p2 !== p1) {
    recipients.push({ phone: p2, locale: parseLocale(row.locale_secondary) });
  }
  return { enabled: true, recipients };
}

export function parseSuperAdminRecipientsJson(json: string | null | undefined): SuperAdminWhatsappRecipient[] {
  if (!json?.trim()) return [];
  try {
    const arr = JSON.parse(json) as unknown;
    if (!Array.isArray(arr)) return [];
    const out: SuperAdminWhatsappRecipient[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const phone = normalizePhoneE164(String((item as { phone?: string }).phone ?? ''));
      if (!phone) continue;
      out.push({
        phone,
        locale: parseLocale((item as { locale?: string }).locale),
        enabled: (item as { enabled?: boolean }).enabled !== false,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function loadSuperAdminWhatsappOrderNotifySettings(
  input?: LoadSuperAdminWhatsappSettingsInput
): Promise<SuperAdminWhatsappOrderNotifySettings> {
  const envFlags = resolveLoadEnvFlags(input);
  const row = await prisma.whatsapp_super_admin_order_notify.findUnique({
    where: { id: 1 },
  });
  const recipients = parseSuperAdminRecipientsJson(row?.recipients_json);
  const stuckEnv = envFlags.stuckOrderEnvEnabled;
  const stuckDb = Boolean(row?.stuck_order_alerts_enabled);
  const monitoringStartedAt = row?.stuck_order_monitoring_started_at ?? null;

  const driverEnv = isWhatsappDriverNewOrderEnabled();
  const driverDb = Boolean(row?.driver_whatsapp_notifications_enabled);
  const driverStartedAt = row?.driver_whatsapp_notifications_started_at ?? null;

  const restaurantPanelEnabled =
    row?.restaurant_whatsapp_notifications_enabled !== undefined
      ? Boolean(row.restaurant_whatsapp_notifications_enabled)
      : true;

  return {
    envEnabled: envFlags.newOrderEnvEnabled,
    enabled: Boolean(row?.enabled) && envFlags.newOrderEnvEnabled,
    recipients,
    stuckOrder: {
      envEnabled: stuckEnv,
      alertsEnabled: stuckDb && stuckEnv,
      restaurantConfirmPendingMinutes: clampMinutes(
        Number(row?.restaurant_confirm_pending_minutes),
        1,
        120,
        5
      ),
      driverUnassignedMinutes: clampMinutes(Number(row?.driver_unassigned_minutes), 1, 180, 10),
      monitoringStartedAt,
    },
    driverWhatsapp: {
      envEnabled: driverEnv,
      notificationsEnabled: driverDb && driverEnv,
      notificationsStartedAt: driverStartedAt,
    },
    restaurantWhatsapp: {
      envNewOrderEnabled: isWhatsappRestaurantNewOrderEnabled(),
      envOrderCancelledEnabled: isWhatsappRestaurantOrderCancelledEnabled(),
      envDailySalesEnabled: isWhatsappRestaurantDailySalesEnabled(),
      panelEnabled: restaurantPanelEnabled,
    },
  };
}

/** Panel global kill switch for restaurant WhatsApp (new order, cancel, daily sales). */
export async function isRestaurantWhatsappPanelGloballyEnabled(): Promise<boolean> {
  const settings = await loadSuperAdminWhatsappOrderNotifySettings();
  return settings.restaurantWhatsapp.panelEnabled;
}

export async function upsertRestaurantWhatsappOrderNotify(input: {
  restaurantId: number;
  enabled: boolean;
  phone_primary?: string | null;
  phone_secondary?: string | null;
  locale_primary?: WhatsappLocale;
  locale_secondary?: WhatsappLocale;
}): Promise<RestaurantWhatsappOrderNotifySettings> {
  const now = new Date();
  await prisma.restaurant_whatsapp_order_notify.upsert({
    where: { restaurant_id: new Prisma.Decimal(input.restaurantId) },
    create: {
      restaurant_id: new Prisma.Decimal(input.restaurantId),
      enabled: input.enabled,
      phone_primary: input.phone_primary?.trim() || null,
      phone_secondary: input.phone_secondary?.trim() || null,
      locale_primary: input.locale_primary ?? 'he',
      locale_secondary: input.locale_secondary ?? 'he',
      updated_at: now,
    },
    update: {
      enabled: input.enabled,
      phone_primary: input.phone_primary?.trim() || null,
      phone_secondary: input.phone_secondary?.trim() || null,
      locale_primary: input.locale_primary ?? 'he',
      locale_secondary: input.locale_secondary ?? 'he',
      updated_at: now,
    },
  });
  return (
    (await loadRestaurantWhatsappOrderNotifySettings(input.restaurantId)) ?? {
      enabled: false,
      recipients: [],
    }
  );
}

export async function upsertSuperAdminWhatsappOrderNotify(input: {
  enabled: boolean;
  recipients: SuperAdminWhatsappRecipient[];
  updatedByAdmin: number | null;
  stuck_order_alerts_enabled?: boolean;
  restaurant_confirm_pending_minutes?: number;
  driver_unassigned_minutes?: number;
  driver_whatsapp_notifications_enabled?: boolean;
  restaurant_whatsapp_notifications_enabled?: boolean;
}): Promise<SuperAdminWhatsappOrderNotifySettings> {
  const now = new Date();
  const sanitized = input.recipients
    .map((r) => {
      const phone = normalizePhoneE164(r.phone);
      if (!phone) return null;
      return {
        phone,
        locale: parseLocale(r.locale),
        enabled: r.enabled !== false,
      };
    })
    .filter(Boolean) as SuperAdminWhatsappRecipient[];

  const existing = await prisma.whatsapp_super_admin_order_notify.findUnique({
    where: { id: 1 },
  });

  const prevStuckEnabled = Boolean(existing?.stuck_order_alerts_enabled);
  const nextStuckEnabled =
    input.stuck_order_alerts_enabled !== undefined
      ? Boolean(input.stuck_order_alerts_enabled)
      : prevStuckEnabled;

  const monitoringStartedAt = resolveStuckOrderMonitoringStartedAt({
    prevAlertsEnabled: prevStuckEnabled,
    nextAlertsEnabled: nextStuckEnabled,
    existingStartedAt: existing?.stuck_order_monitoring_started_at ?? null,
    now,
  });

  const restaurantConfirmPendingMinutes =
    input.restaurant_confirm_pending_minutes !== undefined
      ? clampMinutes(input.restaurant_confirm_pending_minutes, 1, 120, 5)
      : clampMinutes(Number(existing?.restaurant_confirm_pending_minutes), 1, 120, 5);

  const driverUnassignedMinutes =
    input.driver_unassigned_minutes !== undefined
      ? clampMinutes(input.driver_unassigned_minutes, 1, 180, 10)
      : clampMinutes(Number(existing?.driver_unassigned_minutes), 1, 180, 10);

  const prevDriverWhatsappEnabled = Boolean(existing?.driver_whatsapp_notifications_enabled);
  const nextDriverWhatsappEnabled =
    input.driver_whatsapp_notifications_enabled !== undefined
      ? Boolean(input.driver_whatsapp_notifications_enabled)
      : prevDriverWhatsappEnabled;

  const driverWhatsappStartedAt = resolveDriverWhatsappMonitoringStartedAt({
    prevNotificationsEnabled: prevDriverWhatsappEnabled,
    nextNotificationsEnabled: nextDriverWhatsappEnabled,
    existingStartedAt: existing?.driver_whatsapp_notifications_started_at ?? null,
    now,
  });

  const prevRestaurantPanelEnabled =
    existing?.restaurant_whatsapp_notifications_enabled !== undefined
      ? Boolean(existing.restaurant_whatsapp_notifications_enabled)
      : true;
  const nextRestaurantPanelEnabled =
    input.restaurant_whatsapp_notifications_enabled !== undefined
      ? Boolean(input.restaurant_whatsapp_notifications_enabled)
      : prevRestaurantPanelEnabled;

  await prisma.whatsapp_super_admin_order_notify.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: input.enabled,
      recipients_json: JSON.stringify(sanitized),
      stuck_order_alerts_enabled: nextStuckEnabled,
      restaurant_confirm_pending_minutes: restaurantConfirmPendingMinutes,
      driver_unassigned_minutes: driverUnassignedMinutes,
      stuck_order_monitoring_started_at: monitoringStartedAt,
      driver_whatsapp_notifications_enabled: nextDriverWhatsappEnabled,
      driver_whatsapp_notifications_started_at: driverWhatsappStartedAt,
      restaurant_whatsapp_notifications_enabled: nextRestaurantPanelEnabled,
      updated_at: now,
      updated_by_admin:
        input.updatedByAdmin != null ? new Prisma.Decimal(input.updatedByAdmin) : null,
    },
    update: {
      enabled: input.enabled,
      recipients_json: JSON.stringify(sanitized),
      stuck_order_alerts_enabled: nextStuckEnabled,
      restaurant_confirm_pending_minutes: restaurantConfirmPendingMinutes,
      driver_unassigned_minutes: driverUnassignedMinutes,
      stuck_order_monitoring_started_at: monitoringStartedAt,
      driver_whatsapp_notifications_enabled: nextDriverWhatsappEnabled,
      driver_whatsapp_notifications_started_at: driverWhatsappStartedAt,
      restaurant_whatsapp_notifications_enabled: nextRestaurantPanelEnabled,
      updated_at: now,
      updated_by_admin:
        input.updatedByAdmin != null ? new Prisma.Decimal(input.updatedByAdmin) : null,
    },
  });

  return loadSuperAdminWhatsappOrderNotifySettings();
}