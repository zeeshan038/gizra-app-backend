import prisma from '../../../config/database';
import { setBusinessSetting } from '../weeklyTarget/config';
import {
  BUSINESS_SETTING_GOALS_ACTIVATED_AT,
  BUSINESS_SETTING_GOALS_ENABLED,
} from './constants';

export type GoalsConfig = { enabled: boolean; activatedAt: Date | null };

/** Off unless a super admin has switched it on. */
export async function getGoalsConfig(): Promise<GoalsConfig> {
  const rows = await prisma.business_settings.findMany({
    where: { key: { in: [BUSINESS_SETTING_GOALS_ENABLED, BUSINESS_SETTING_GOALS_ACTIVATED_AT] } },
    select: { key: true, value: true },
  });
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const raw = map.get(BUSINESS_SETTING_GOALS_ACTIVATED_AT);
  const activatedAt = raw ? new Date(raw) : null;
  return {
    enabled: map.get(BUSINESS_SETTING_GOALS_ENABLED) === '1',
    activatedAt: activatedAt && !Number.isNaN(activatedAt.getTime()) ? activatedAt : null,
  };
}

export async function setGoalsEnabled(enabled: boolean): Promise<GoalsConfig> {
  const current = await getGoalsConfig();
  // Reset on every switch-on, so deliveries made while the feature was off are not counted.
  if (enabled && !current.enabled) {
    await setBusinessSetting(BUSINESS_SETTING_GOALS_ACTIVATED_AT, new Date().toISOString());
  }
  await setBusinessSetting(BUSINESS_SETTING_GOALS_ENABLED, enabled ? '1' : '0');
  return getGoalsConfig();
}
