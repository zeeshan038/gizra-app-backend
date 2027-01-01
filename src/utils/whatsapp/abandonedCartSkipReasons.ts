/** Map internal skip codes to operator-facing labels (User Funnel / admin). */
const SKIP_LABELS: Record<string, string> = {
  missing_customer_phone: 'Customer phone missing on profile',
  invalid_phone: 'Phone number invalid (E.164 normalization failed)',
  marketing_opt_out: 'Customer has not opted in to WhatsApp marketing',
  phone_not_verified: 'Phone number not verified by OTP',
  marketing_opt_out_no_user: 'Marketing message requires a linked customer account',
  content_sid_missing: 'Abandoned-cart Twilio Content SID not configured',
  twilio_credentials_missing: 'Twilio credentials incomplete on server',
  whatsapp_disabled: 'WhatsApp master switch disabled (WHATSAPP_ENABLED)',
  whatsapp_recovery_disabled_or_missing_url:
    'Cart recovery disabled (enable Twilio cart or webhook URL)',
  whatsapp_recovery_twilio_disabled:
    'Twilio cart recovery flag off (WHATSAPP_CART_TWILIO_ENABLED / CART_RECOVERY_ENABLED)',
  missing_webhook_url: 'Webhook URL missing for legacy cart recovery',
  twilio_send_failed: 'Twilio API rejected the send',
  stale_order_lifecycle: 'Order state changed before send (stale)',
  not_found: 'WhatsApp message row not found',
  create_failed: 'Could not create WhatsApp message row',
  message_canceled: 'Cancelled before sending (customer opted out or cart no longer abandoned)',
  cart_no_longer_abandoned: 'Cart no longer abandoned',
  reminders_disabled: 'Cart reminders are switched off (ABANDONED_CART_REMINDERS_ENABLED)',
  daily_limit_reached: 'Customer already got a cart reminder in the last 24 hours',
};

export function formatWhatsappSkipReason(code: string | null | undefined): string | null {
  if (!code?.trim()) return null;
  const key = code.trim();
  if (SKIP_LABELS[key]) return SKIP_LABELS[key];
  if (key.startsWith('http_')) return `Webhook delivery failed (${key})`;
  return key.replace(/_/g, ' ');
}

/** Twilio pipeline status for an abandoned-cart recovery (distinct from session whatsapp_status). */
export function describeWhatsappTwilioPipelineStatus(messageStatus: string | null | undefined): {
  label: string;
  accepted_by_twilio: boolean;
  delivered_to_device: boolean;
} | null {
  if (!messageStatus?.trim()) return null;
  const s = messageStatus.trim().toLowerCase();
  const delivered_to_device = s === 'delivered' || s === 'read';
  const accepted_by_twilio =
    delivered_to_device || s === 'sent' || s === 'queued' || s === 'accepted';
  const label = delivered_to_device
    ? s === 'read'
      ? 'Read on WhatsApp'
      : 'Delivered on WhatsApp'
    : accepted_by_twilio
      ? 'Accepted by Twilio (not yet delivered)'
      : s === 'failed' || s === 'undelivered'
        ? 'Twilio send failed'
        : messageStatus;
  return { label, accepted_by_twilio, delivered_to_device };
}