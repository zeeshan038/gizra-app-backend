import {
  contentSidEnvName,
  isWhatsappDriverNewOrderEnabled,
  isWhatsappMasterEnabled,
  isWhatsappOrderEnabled,
  isWhatsappRestaurantNewOrderEnabled,
  isWhatsappRestaurantNewOrderV3Enabled,
  isWhatsappSuperAdminNewOrderEnabled,
  resolveContentSid,
  twilioCredentialsReady,
} from '../../src/utils/whatsapp/config';
import { getNotificationOutboxRolloutCutoff } from '../../src/utils/payment/notificationOutboxRollout';
import type { WhatsappMessageType, WhatsappLocale } from '../../src/utils/whatsapp/types';

const FORBIDDEN_DB = [/backend-prod\.gizra\.app/i, /backend-prod/i, /gizra_prod/i, /prod\.gizra/i];
const ALLOWED_DB = [/127\.0\.0\.1/i, /localhost/i, /backend-dev/i];

export function assertDevelopmentTarget(): { databaseUrlHost: string; apiPublicUrl: string } {
  const databaseUrl = process.env.DATABASE_URL ?? '';
  if (!databaseUrl) {
    throw new Error('[whatsapp-e2e] DATABASE_URL is required');
  }
  if (FORBIDDEN_DB.some((r) => r.test(databaseUrl))) {
    throw new Error('[whatsapp-e2e] Refusing to run: DATABASE_URL looks like production');
  }
  const apiPublic = (process.env.API_PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  if (/backend-prod\.gizra\.app/i.test(apiPublic)) {
    throw new Error('[whatsapp-e2e] Refusing to run: API_PUBLIC_URL is production');
  }
  if (!ALLOWED_DB.some((r) => r.test(databaseUrl)) && process.env.WHATSAPP_E2E_ACK_NONLOCAL_DB !== '1') {
    throw new Error(
      '[whatsapp-e2e] DATABASE_URL is not localhost/backend-dev. Set WHATSAPP_E2E_ACK_NONLOCAL_DB=1 only if you are certain this is development.'
    );
  }

  let databaseUrlHost = databaseUrl;
  try {
    databaseUrlHost = new URL(databaseUrl.replace(/^postgresql:/, 'http:')).host;
  } catch {
    /* keep raw */
  }
  return { databaseUrlHost, apiPublicUrl: apiPublic };
}

export type WhatsappE2eConfigCheck = {
  ok: boolean;
  errors: string[];
  warnings: string[];
};

const REQUIRED_TYPES: WhatsappMessageType[] = [
  'order_confirmed',
  'restaurant_new_order_v3',
  'super_admin_new_order',
  'driver_order_request',
];

export async function checkWhatsappE2eConfiguration(locale: WhatsappLocale): Promise<WhatsappE2eConfigCheck> {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isWhatsappMasterEnabled()) errors.push('WHATSAPP_ENABLED is not 1');
  if (!isWhatsappOrderEnabled()) errors.push('WHATSAPP_ORDER_ENABLED is not 1');
  if (!isWhatsappRestaurantNewOrderEnabled()) {
    errors.push('WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED is not 1');
  }
  if (!isWhatsappRestaurantNewOrderV3Enabled()) {
    errors.push('WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED is not 1');
  }
  if (!isWhatsappSuperAdminNewOrderEnabled()) {
    errors.push('WHATSAPP_SUPER_ADMIN_NEW_ORDER_ENABLED is not 1');
  }
  if (!isWhatsappDriverNewOrderEnabled()) {
    errors.push('WHATSAPP_DRIVER_NEW_ORDER_ENABLED is not 1');
  }
  if (!twilioCredentialsReady()) {
    errors.push('Twilio credentials incomplete (TWILIO_ACCOUNT_SID / AUTH_TOKEN / WHATSAPP_FROM)');
  }

  for (const messageType of REQUIRED_TYPES) {
    if (!resolveContentSid(messageType, locale)) {
      errors.push(`Missing Content SID: ${contentSidEnvName(messageType, locale)}`);
    }
  }

  const cutoff = await getNotificationOutboxRolloutCutoff();
  if (!cutoff) {
    errors.push(
      'Notification outbox rollout cutoff missing (NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_AT or business_settings.notification_outbox_rollout_cutoff_at)'
    );
  }

  if (process.env.HYP_PAYMENT_RECONCILIATION === '1') {
    warnings.push(
      'HYP_PAYMENT_RECONCILIATION=1 — script does not start workers, but ensure dev server is not replaying old outbox rows during the test'
    );
  }

  return { ok: errors.length === 0, errors, warnings };
}

export function restaurantPanelBaseUrl(): string {
  const raw =
    process.env.WHATSAPP_E2E_RESTAURANT_PANEL_BASE?.trim() ||
    process.env.GIZRA_RESTAURANT_PANEL_URL?.trim() ||
    'https://dev.restaurant.gizra.app';
  return raw.replace(/\/$/, '');
}

export function restaurantOrderDetailUrls(orderId: string, base = restaurantPanelBaseUrl()) {
  const detailPath = `/orders/detail/${orderId}`;
  return {
    orderDetailUrl: `${base}${detailPath}`,
    loginThenOrderUrl: `${base}/login?redirect=${encodeURIComponent(detailPath)}`,
    note:
      'Open while logged in as the test vendor. If session expired, use loginThenOrderUrl; vendor APIs scope orders to your restaurant.',
  };
}