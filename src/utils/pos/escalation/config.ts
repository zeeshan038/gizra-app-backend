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

/** Master switch for POS unacked escalation worker (default off until rollout). */
export function isPosEscalationMasterEnabled(): boolean {
  return envFlag('POS_ESCALATION_ENABLED', false);
}

export function isPosEscalationVoiceEnabled(): boolean {
  return isPosEscalationMasterEnabled() && envFlag('POS_ESCALATION_VOICE_ENABLED', false);
}

export function isPosEscalationWhatsappEnabled(): boolean {
  return (
    isPosEscalationMasterEnabled() &&
    envFlag('POS_ESCALATION_WHATSAPP_ENABLED', false) &&
    envFlag('WHATSAPP_POS_UNACKED_ESCALATION_ENABLED', false)
  );
}

export function posEscalationThresholdMs(): number {
  return envInt('POS_ESCALATION_THRESHOLD_SEC', 45) * 1000;
}

export function posEscalationWorkerPollMs(): number {
  return envInt('POS_ESCALATION_WORKER_MS', 5000);
}

export function posEscalationMaxAttempts(): number {
  return envInt('POS_ESCALATION_MAX_ATTEMPTS', 5);
}

export function twilioVoiceFromE164(): string | null {
  const raw = process.env.TWILIO_VOICE_FROM?.trim();
  if (!raw) return null;
  return raw.startsWith('+') ? raw : `+${raw.replace(/[^\d]/g, '')}`;
}

export function twilioVoiceStatusCallbackUrl(): string | null {
  return process.env.TWILIO_VOICE_STATUS_CALLBACK_URL?.trim() || null;
}