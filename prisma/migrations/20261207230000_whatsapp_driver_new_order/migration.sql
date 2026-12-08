-- Phase 4: Driver new-order WhatsApp opt-in + Super Admin global toggle.

ALTER TABLE delivery_men
  ADD COLUMN IF NOT EXISTS whatsapp_order_notify_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS whatsapp_locale VARCHAR(8) NOT NULL DEFAULT 'he';

ALTER TABLE whatsapp_super_admin_order_notify
  ADD COLUMN IF NOT EXISTS driver_whatsapp_notifications_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS driver_whatsapp_notifications_started_at TIMESTAMPTZ;