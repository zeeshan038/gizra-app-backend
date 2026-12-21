import prisma from '../../../config/database';
import {
  calculateWeeklyHighlightMetrics,
  getZoneIdsWithWeeklyCreditsInPeriod,
  upsertWeeklyZoneHighlightSnapshot,
} from './calculate';
import { tryAutoBroadcastWeeklyHighlight } from './broadcast';

export async function generateWeeklyHighlightsForClosedPeriod(periodId: bigint): Promise<void> {
  const period = await prisma.dm_weekly_periods.findUnique({ where: { id: periodId } });
  if (!period?.closed_at) return;

  const zoneIds = await getZoneIdsWithWeeklyCreditsInPeriod(periodId);
  for (const zoneId of zoneIds) {
    const settings = await prisma.dm_zone_weekly_highlight_settings.findUnique({
      where: { zone_id: zoneId },
    });
  const fastestEnabled = settings?.fastest_highlight_enabled ?? false;

    if (
      settings?.highlights_activated_at &&
      period.week_starts_at.getTime() < settings.highlights_activated_at.getTime()
    ) {
      continue;
    }

    const metrics = await calculateWeeklyHighlightMetrics(periodId, zoneId, fastestEnabled);
    const row = await upsertWeeklyZoneHighlightSnapshot(
      periodId,
      zoneId,
      period.week_key,
      metrics
    );

    if (settings?.auto_broadcast_enabled && !row.auto_broadcasted) {
      await tryAutoBroadcastWeeklyHighlight(row.id);
    }
  }
}