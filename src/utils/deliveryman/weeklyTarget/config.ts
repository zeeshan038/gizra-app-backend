import prisma from '../../../config/database';
import {
  BUSINESS_SETTING_ENFORCEMENT_ENABLED,
  BUSINESS_SETTING_FEATURE_ACTIVATED_AT,
  BUSINESS_SETTING_FEATURE_ENABLED,
  BUSINESS_SETTING_TARGET_DELIVERIES,
  DEFAULT_WEEKLY_TARGET,
} from './constants';

export type WeeklyTargetConfig = {
  featureEnabled: boolean;
  enforcementEnabled: boolean;
  targetDeliveries: number;
  featureActivatedAt: Date | null;
};

function parseBool(raw: string | null | undefined): boolean {
  return raw === '1' || raw === 'true';
}

function parseTarget(raw: string | null | undefined): number {
  const n = raw != null ? Number.parseInt(String(raw), 10) : Number.NaN;
  if (n === 5 || n === 6) return n;
  return DEFAULT_WEEKLY_TARGET;
}

export async function getWeeklyTargetConfig(): Promise<WeeklyTargetConfig> {
  const keys = [
    BUSINESS_SETTING_FEATURE_ENABLED,
    BUSINESS_SETTING_ENFORCEMENT_ENABLED,
    BUSINESS_SETTING_TARGET_DELIVERIES,
    BUSINESS_SETTING_FEATURE_ACTIVATED_AT,
  ];
  const rows = await prisma.business_settings.findMany({
    where: { key: { in: keys } },
    select: { key: true, value: true },
  });
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const activatedRaw = map.get(BUSINESS_SETTING_FEATURE_ACTIVATED_AT);
  let featureActivatedAt: Date | null = null;
  if (activatedRaw?.trim()) {
    const d = new Date(activatedRaw);
    if (!Number.isNaN(d.getTime())) featureActivatedAt = d;
  }
  return {
    featureEnabled: parseBool(map.get(BUSINESS_SETTING_FEATURE_ENABLED)),
    enforcementEnabled: parseBool(map.get(BUSINESS_SETTING_ENFORCEMENT_ENABLED)),
    targetDeliveries: parseTarget(map.get(BUSINESS_SETTING_TARGET_DELIVERIES)),
    featureActivatedAt,
  };
}

export async function setBusinessSetting(key: string, value: string): Promise<void> {
  const existing = await prisma.business_settings.findFirst({ where: { key } });
  const now = new Date();
  if (existing) {
    await prisma.business_settings.update({
      where: { id: existing.id },
      data: { value, updated_at: now },
    });
    return;
  }
  await prisma.business_settings.create({
    data: { key, value, created_at: now, updated_at: now },
  });
}

export async function updateWeeklyTargetSettings(input: {
  featureEnabled?: boolean;
  enforcementEnabled?: boolean;
  targetDeliveries?: number;
}): Promise<WeeklyTargetConfig> {
  const now = new Date();
  const current = await getWeeklyTargetConfig();

  if (input.featureEnabled !== undefined) {
    await setBusinessSetting(
      BUSINESS_SETTING_FEATURE_ENABLED,
      input.featureEnabled ? '1' : '0'
    );
    if (input.featureEnabled && !current.featureActivatedAt) {
      await setBusinessSetting(BUSINESS_SETTING_FEATURE_ACTIVATED_AT, now.toISOString());
    }
  }

  if (input.enforcementEnabled !== undefined) {
    await setBusinessSetting(
      BUSINESS_SETTING_ENFORCEMENT_ENABLED,
      input.enforcementEnabled ? '1' : '0'
    );
  }

  if (input.targetDeliveries !== undefined) {
    const t = input.targetDeliveries === 5 ? 5 : 6;
    await setBusinessSetting(BUSINESS_SETTING_TARGET_DELIVERIES, String(t));
  }

  return getWeeklyTargetConfig();
}