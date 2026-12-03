-- Scheduled order vendor prep reminder (idempotent).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS vendor_schedule_alert_at TIMESTAMPTZ(6);