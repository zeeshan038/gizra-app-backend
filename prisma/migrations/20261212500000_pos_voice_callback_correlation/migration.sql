BEGIN;

ALTER TABLE pos_escalation_deliveries
  ADD COLUMN IF NOT EXISTS voice_attempt_seq INT,
  ADD COLUMN IF NOT EXISTS voice_callback_token VARCHAR(64);

CREATE INDEX IF NOT EXISTS pos_escalation_deliveries_voice_callback_idx
  ON pos_escalation_deliveries (id, voice_attempt_seq, voice_callback_token)
  WHERE channel = 'voice';

DROP INDEX IF EXISTS pos_escalation_deliveries_pending_idx;
CREATE INDEX IF NOT EXISTS pos_escalation_deliveries_pending_idx
  ON pos_escalation_deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'failed', 'attempting', 'dialing');

COMMENT ON COLUMN pos_escalation_deliveries.voice_attempt_seq IS
  'Attempt number embedded in Twilio voice status callback URL.';
COMMENT ON COLUMN pos_escalation_deliveries.voice_callback_token IS
  'HMAC token for correlating Twilio status callbacks when CallSid was not persisted.';

COMMIT;