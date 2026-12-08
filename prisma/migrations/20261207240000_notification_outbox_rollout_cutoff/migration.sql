-- Persistent incoming-order notification rollout cutoff (overridable via NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_AT).
INSERT INTO business_settings (key, value, created_at, updated_at)
SELECT
  'notification_outbox_rollout_cutoff_at',
  to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  NOW(),
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM business_settings WHERE key = 'notification_outbox_rollout_cutoff_at'
);