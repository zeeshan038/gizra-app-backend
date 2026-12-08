-- Global restaurant WhatsApp toggle on super-admin settings row (panel runtime, env still required).

ALTER TABLE whatsapp_super_admin_order_notify
  ADD COLUMN IF NOT EXISTS restaurant_whatsapp_notifications_enabled BOOLEAN NOT NULL DEFAULT TRUE;