export type WhatsappMessageType =
  | 'login_otp'
  | 'order_confirmed'
  | 'out_for_delivery'
  | 'order_delivered'
  | 'order_cancelled'
  | 'abandoned_cart'
  | 'coupon_winner'
  | 'marketing_broadcast'
  | 'restaurant_new_order'
  | 'restaurant_new_order_v3'
  | 'super_admin_new_order'
  | 'restaurant_order_cancelled'
  | 'super_admin_order_cancelled'
  | 'super_admin_stuck_order'
  | 'driver_order_request'
  | 'restaurant_daily_sales'
  | 'restaurant_pos_unacked_escalation'
  | 'app_store_review';

export type WhatsappLocale = 'he' | 'en';

export type WhatsappMessageStatus =
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'undelivered'
  | 'canceled'
  | 'skipped';

export const MARKETING_MESSAGE_TYPES: ReadonlySet<WhatsappMessageType> = new Set([
  'abandoned_cart',
  'coupon_winner',
  'marketing_broadcast',
  'app_store_review',
]);

export const TRANSACTIONAL_MESSAGE_TYPES: ReadonlySet<WhatsappMessageType> = new Set([
  'login_otp',
  'order_confirmed',
  'out_for_delivery',
  'order_delivered',
  'order_cancelled',
  'restaurant_new_order',
  'restaurant_new_order_v3',
  'super_admin_new_order',
  'restaurant_order_cancelled',
  'super_admin_order_cancelled',
  'super_admin_stuck_order',
  'driver_order_request',
  'restaurant_daily_sales',
  'restaurant_pos_unacked_escalation',
]);
