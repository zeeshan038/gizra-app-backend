-- Phase 3: Super Admin stuck-order WhatsApp settings on singleton row.

ALTER TABLE whatsapp_super_admin_order_notify
  ADD COLUMN IF NOT EXISTS stuck_order_alerts_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS restaurant_confirm_pending_minutes INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS driver_unassigned_minutes INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS stuck_order_monitoring_started_at TIMESTAMPTZ;