import {
  clearBusinessSettingsCache,
  getBusinessSetting,
  parseBusinessSettingFlagValue,
} from '../consumer/businessSettings';
import { upsertBusinessSettings } from '../admin/businessSetup/store';
import { isWhatsappMasterEnabled } from './config';

export const APP_REVIEW_SETTING_KEYS = {
  panelEnabled: 'whatsapp_app_review_panel_enabled',
  delayMinutes: 'whatsapp_app_review_delay_minutes',
  cooldownDays: 'whatsapp_app_review_cooldown_days',
  panelStartedAt: 'whatsapp_app_review_panel_started_at',
} as const;

function envFlag(name: string, defaultOn = false): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return defaultOn;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** Env rollout flag only (does not imply master WhatsApp on). */
export function isWhatsappAppReviewEnvFlagOn(): boolean {
  return envFlag('WHATSAPP_APP_REVIEW_ENABLED', false);
}

export function appReviewDelayMinutesEnvDefault(): number {
  return envInt('WHATSAPP_APP_REVIEW_DELAY_MINUTES', 20);
}

export function appReviewCooldownDaysEnvDefault(): number {
  return envInt('WHATSAPP_APP_REVIEW_COOLDOWN_DAYS', 60);
}

export type AppReviewPanelSettings = {
  env_enabled: boolean;
  panel_enabled: boolean;
  delay_minutes: number;
  cooldown_days: number;
  panel_started_at: string | null;
  active: boolean;
};

export async function loadAppReviewPanelSettings(): Promise<AppReviewPanelSettings> {
  const [panelRaw, delayRaw, cooldownRaw, startedRaw] = await Promise.all([
    getBusinessSetting(APP_REVIEW_SETTING_KEYS.panelEnabled),
    getBusinessSetting(APP_REVIEW_SETTING_KEYS.delayMinutes),
    getBusinessSetting(APP_REVIEW_SETTING_KEYS.cooldownDays),
    getBusinessSetting(APP_REVIEW_SETTING_KEYS.panelStartedAt),
  ]);

  const env_enabled = isWhatsappAppReviewEnvFlagOn();
  const panel_enabled = parseBusinessSettingFlagValue(panelRaw);
  const delay_minutes =
    delayRaw != null && delayRaw !== ''
      ? Math.min(24 * 60, Math.max(1, Math.floor(Number(delayRaw) || appReviewDelayMinutesEnvDefault())))
      : appReviewDelayMinutesEnvDefault();
  const cooldown_days =
    cooldownRaw != null && cooldownRaw !== ''
      ? Math.min(365, Math.max(1, Math.floor(Number(cooldownRaw) || appReviewCooldownDaysEnvDefault())))
      : appReviewCooldownDaysEnvDefault();

  const active = isWhatsappMasterEnabled() && env_enabled && panel_enabled;

  return {
    env_enabled,
    panel_enabled,
    delay_minutes,
    cooldown_days,
    panel_started_at: startedRaw?.trim() || null,
    active,
  };
}

export async function isWhatsappAppReviewAutomationActive(): Promise<boolean> {
  const s = await loadAppReviewPanelSettings();
  return s.active;
}

export async function upsertAppReviewPanelSettings(input: {
  panel_enabled: boolean;
  delay_minutes: number;
  cooldown_days: number;
}): Promise<AppReviewPanelSettings> {
  const prev = await loadAppReviewPanelSettings();
  const delay = Math.min(24 * 60, Math.max(1, Math.floor(input.delay_minutes)));
  const cooldown = Math.min(365, Math.max(1, Math.floor(input.cooldown_days)));

  let startedAt = prev.panel_started_at;
  if (input.panel_enabled && !prev.panel_enabled) {
    startedAt = new Date().toISOString();
  }
  if (!input.panel_enabled) {
    startedAt = prev.panel_started_at;
  }

  await upsertBusinessSettings({
    [APP_REVIEW_SETTING_KEYS.panelEnabled]: input.panel_enabled ? '1' : '0',
    [APP_REVIEW_SETTING_KEYS.delayMinutes]: String(delay),
    [APP_REVIEW_SETTING_KEYS.cooldownDays]: String(cooldown),
    [APP_REVIEW_SETTING_KEYS.panelStartedAt]: startedAt,
  });
  clearBusinessSettingsCache();

  return loadAppReviewPanelSettings();
}

export function isValidStoreUrl(url: string | null | undefined): boolean {
  if (!url?.trim()) return false;
  try {
    const u = new URL(url.trim());
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}