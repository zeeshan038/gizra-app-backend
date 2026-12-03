import prisma from '../../config/database';

const cache = new Map<string, string | null>();

/** Order-mode toggles: enabled unless admin explicitly set 0/false (matches vendor setup UI). */
const DEFAULT_ON_WHEN_MISSING = new Set([
  'home_delivery',
  'take_away',
  'instant_order',
  'schedule_order',
]);

export function businessSettingFlagOn(raw: string | null): boolean {
  if (raw === '0' || raw === 'false') return false;
  return raw == null || raw === '1' || raw === 'true';
}

/**
 * Accepts plain `1`/`true` and legacy PHP JSON `{"status":"1"}` (cash_on_delivery / digital_payment).
 */
export function parseBusinessSettingFlagValue(raw: string | null | undefined): boolean {
  if (raw == null || raw === '') return false;
  if (raw === '1' || raw === 'true' || raw === 'TRUE') return true;
  if (raw === '0' || raw === 'false' || raw === 'FALSE') return false;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { status?: unknown };
      return Number(parsed?.status) === 1;
    } catch {
      return false;
    }
  }
  return false;
}

export function clearBusinessSettingsCache(): void {
  cache.clear();
}

export async function getBusinessSetting(key: string): Promise<string | null> {
  if (cache.has(key)) {
    return cache.get(key) ?? null;
  }
  const row = await prisma.business_settings.findFirst({ where: { key } });
  const value = row?.value ?? null;
  cache.set(key, value);
  return value;
}

export async function getBusinessSettingNumber(key: string, fallback = 0): Promise<number> {
  const raw = await getBusinessSetting(key);
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export async function getBusinessSettingFlag(key: string): Promise<boolean> {
  const raw = await getBusinessSetting(key);
  if (DEFAULT_ON_WHEN_MISSING.has(key)) {
    return businessSettingFlagOn(raw);
  }
  return parseBusinessSettingFlagValue(raw);
}

export function parseJsonSetting<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
