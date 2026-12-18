import type { WhatsappLocale, WhatsappMessageType } from './types';

function envFlag(name: string, defaultOn = false): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return defaultOn;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** Master switch — credentials alone do not send. */
export function isWhatsappMasterEnabled(): boolean {
  return envFlag('WHATSAPP_ENABLED', false);
}

export function isWhatsappOtpEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_OTP_ENABLED', false);
}

export function isWhatsappOrderEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_ORDER_ENABLED', false);
}

/** Twilio Content SID path for abandoned cart (replaces external bot webhook when on). */
export function isWhatsappCartTwilioEnabled(): boolean {
  return (
    isWhatsappMasterEnabled() &&
    (envFlag('WHATSAPP_CART_TWILIO_ENABLED', false) ||
      envFlag('CART_RECOVERY_ENABLED', false))
  );
}

export function isWhatsappMarketingEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_MARKETING_ENABLED', false);
}

export function isWhatsappCouponEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_COUPON_ENABLED', false);
}

/** Post-delivery app store review WhatsApp (also requires admin panel toggle). */
export function isWhatsappAppReviewEnvEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_APP_REVIEW_ENABLED', false);
}

/** WhatsApp to restaurant on new order (pending acceptance). */
export function isWhatsappRestaurantNewOrderEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED', false);
}

/** Twilio-approved Restaurant New Order V3 templates (explicit rollout; V2 remains default). */
export function isWhatsappRestaurantNewOrderV3Enabled(): boolean {
  return (
    isWhatsappRestaurantNewOrderEnabled() &&
    envFlag('WHATSAPP_RESTAURANT_NEW_ORDER_V3_ENABLED', false)
  );
}

/** Super Admin incoming-order alerts (disabled by default). */
export function isWhatsappSuperAdminNewOrderEnabled(): boolean {
  return (
    isWhatsappMasterEnabled() &&
    envFlag('WHATSAPP_SUPER_ADMIN_NEW_ORDER_ENABLED', false)
  );
}

/** Restaurant order-cancelled templates (Phase 2; disabled by default). */
export function isWhatsappRestaurantOrderCancelledEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_RESTAURANT_ORDER_CANCELLED_ENABLED', false);
}

/** Super Admin order-cancelled / rejection alerts (Phase 2; disabled by default). */
export function isWhatsappSuperAdminOrderCancelledEnabled(): boolean {
  return (
    isWhatsappMasterEnabled() &&
    envFlag('WHATSAPP_SUPER_ADMIN_ORDER_CANCELLED_ENABLED', false)
  );
}

/** Super Admin stuck-order alerts (Phase 3; disabled by default). */
export function isWhatsappSuperAdminStuckOrderEnabled(): boolean {
  return (
    isWhatsappMasterEnabled() &&
    envFlag('WHATSAPP_SUPER_ADMIN_STUCK_ORDER_ENABLED', false)
  );
}

/** Driver new-order WhatsApp (Phase 4 deployment safety; default off). */
export function isWhatsappDriverNewOrderEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_DRIVER_NEW_ORDER_ENABLED', false);
}

/** Daily sales summary WhatsApp to restaurants. */
export function isWhatsappRestaurantDailySalesEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_RESTAURANT_DAILY_SALES_ENABLED', false);
}

/** closing = after restaurant closeing_time; midnight = ~00:05 Israel for previous day */
export function restaurantDailySalesMode(): 'closing' | 'midnight' {
  const raw = (process.env.WHATSAPP_RESTAURANT_DAILY_SALES_MODE || 'closing').trim().toLowerCase();
  return raw === 'midnight' ? 'midnight' : 'closing';
}

export function restaurantWhatsappDefaultLocale(): WhatsappLocale {
  const raw = (process.env.WHATSAPP_RESTAURANT_DEFAULT_LANG || 'he').trim().toLowerCase();
  return raw.startsWith('en') ? 'en' : 'he';
}

export function cartAbandonMinutes(): number {
  return envInt('CART_ABANDON_MINUTES', envInt('ABANDONED_CART_MINUTES', 20));
}

export function twilioAccountSid(): string | null {
  return process.env.TWILIO_ACCOUNT_SID?.trim() || null;
}

export function twilioAuthToken(): string | null {
  return process.env.TWILIO_AUTH_TOKEN?.trim() || null;
}

/** Always returns whatsapp:+E164 or null. */
export function twilioWhatsappFrom(): string | null {
  const raw = process.env.TWILIO_WHATSAPP_FROM?.trim();
  if (!raw) return null;
  if (raw.startsWith('whatsapp:')) return raw;
  const digits = raw.startsWith('+') ? raw : `+${raw.replace(/^\+/, '')}`;
  return `whatsapp:${digits.startsWith('+') ? digits : `+${digits}`}`;
}

export function twilioStatusCallbackUrl(): string | null {
  return process.env.TWILIO_WHATSAPP_STATUS_CALLBACK_URL?.trim() || null;
}

export function twilioCredentialsReady(): boolean {
  return Boolean(twilioAccountSid() && twilioAuthToken() && twilioWhatsappFrom());
}

const CONTENT_SID_ENV: Record<WhatsappMessageType, Record<WhatsappLocale, string>> = {
  login_otp: {
    he: 'TWILIO_CONTENT_SID_LOGIN_OTP_HE',
    en: 'TWILIO_CONTENT_SID_LOGIN_OTP_EN',
  },
  order_confirmed: {
    he: 'TWILIO_CONTENT_SID_ORDER_CONFIRMED_HE',
    en: 'TWILIO_CONTENT_SID_ORDER_CONFIRMED_EN',
  },
  out_for_delivery: {
    he: 'TWILIO_CONTENT_SID_OUT_FOR_DELIVERY_HE',
    en: 'TWILIO_CONTENT_SID_OUT_FOR_DELIVERY_EN',
  },
  order_delivered: {
    he: 'TWILIO_CONTENT_SID_ORDER_DELIVERED_HE',
    en: 'TWILIO_CONTENT_SID_ORDER_DELIVERED_EN',
  },
  order_cancelled: {
    he: 'TWILIO_CONTENT_SID_ORDER_CANCELLED_HE',
    en: 'TWILIO_CONTENT_SID_ORDER_CANCELLED_EN',
  },
  abandoned_cart: {
    he: 'TWILIO_CONTENT_SID_ABANDONED_CART_HE',
    en: 'TWILIO_CONTENT_SID_ABANDONED_CART_EN',
  },
  coupon_winner: {
    he: 'TWILIO_CONTENT_SID_COUPON_WINNER_HE',
    en: 'TWILIO_CONTENT_SID_COUPON_WINNER_EN',
  },
  marketing_broadcast: {
    he: 'TWILIO_CONTENT_SID_MARKETING_BROADCAST_HE',
    en: 'TWILIO_CONTENT_SID_MARKETING_BROADCAST_EN',
  },
  restaurant_new_order: {
    he: 'TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_HE',
    en: 'TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_EN',
  },
  restaurant_new_order_v3: {
    he: 'TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_V3_HE',
    en: 'TWILIO_CONTENT_SID_NEW_ORDER_REQUEST_V3_EN',
  },
  super_admin_new_order: {
    he: 'TWILIO_CONTENT_SID_SUPER_ADMIN_NEW_ORDER_HE',
    en: 'TWILIO_CONTENT_SID_SUPER_ADMIN_NEW_ORDER_EN',
  },
  restaurant_order_cancelled: {
    he: 'TWILIO_CONTENT_SID_RESTAURANT_ORDER_CANCELLED_HE',
    en: 'TWILIO_CONTENT_SID_RESTAURANT_ORDER_CANCELLED_EN',
  },
  super_admin_order_cancelled: {
    he: 'TWILIO_CONTENT_SID_SUPER_ADMIN_ORDER_CANCELLED_HE',
    en: 'TWILIO_CONTENT_SID_SUPER_ADMIN_ORDER_CANCELLED_EN',
  },
  super_admin_stuck_order: {
    he: 'TWILIO_CONTENT_SID_SUPER_ADMIN_STUCK_ORDER_HE',
    en: 'TWILIO_CONTENT_SID_SUPER_ADMIN_STUCK_ORDER_EN',
  },
  driver_order_request: {
    he: 'TWILIO_CONTENT_SID_DRIVER_ORDER_REQUEST_HE',
    en: 'TWILIO_CONTENT_SID_DRIVER_ORDER_REQUEST_EN',
  },
  restaurant_daily_sales: {
    he: 'TWILIO_CONTENT_SID_DAILY_SALES_REPORT_HE',
    en: 'TWILIO_CONTENT_SID_DAILY_SALES_REPORT_EN',
  },
  restaurant_pos_unacked_escalation: {
    he: 'TWILIO_CONTENT_SID_POS_UNACKED_ESCALATION_HE',
    en: 'TWILIO_CONTENT_SID_POS_UNACKED_ESCALATION_EN',
  },
  app_store_review: {
    he: 'TWILIO_CONTENT_SID_APP_STORE_REVIEW_HE',
    en: 'TWILIO_CONTENT_SID_APP_STORE_REVIEW_EN',
  },
};

/** POS unacknowledged escalation WhatsApp (Phase 3; separate from immediate new-order templates). */
export function isWhatsappPosUnackedEscalationEnabled(): boolean {
  return isWhatsappMasterEnabled() && envFlag('WHATSAPP_POS_UNACKED_ESCALATION_ENABLED', false);
}

export function resolveContentSid(
  type: WhatsappMessageType,
  locale: WhatsappLocale
): string | null {
  const envName = CONTENT_SID_ENV[type][locale];
  const sid = process.env[envName]?.trim();
  if (sid) return sid;
  if (locale !== 'he') {
    const he = process.env[CONTENT_SID_ENV[type].he]?.trim();
    if (he) return he;
  }
  return null;
}

export function contentSidEnvName(
  type: WhatsappMessageType,
  locale: WhatsappLocale
): string {
  return CONTENT_SID_ENV[type][locale];
}

export function trackingUrlForOrder(orderId: string | number | bigint): string {
  const base =
    process.env.GIZRA_CUSTOMER_APP_TRACKING_URL_BASE?.trim() || 'gizra://orders';
  const id = String(orderId);
  if (base.includes('{id}')) return base.replace(/\{id\}/g, id);
  return `${base.replace(/\/$/, '')}/${id}`;
}

export function whatsappWorkerPollMs(): number {
  return envInt('WHATSAPP_WORKER_POLL_MS', 5000);
}

export function whatsappMaxSendAttempts(): number {
  return envInt('WHATSAPP_MAX_SEND_ATTEMPTS', 5);
}

export function otpExpiryMinutes(): number {
  return envInt('WHATSAPP_OTP_EXPIRY_MINUTES', 5);
}
