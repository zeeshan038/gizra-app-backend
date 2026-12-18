import prisma from '../../../config/database';
import {
  calculateWeeklyHighlightMetrics,
  upsertWeeklyZoneHighlightSnapshot,
} from '../../deliveryman/weeklyHighlights/calculate';
import { publishAndBroadcastWeeklyHighlight } from '../../deliveryman/weeklyHighlights/broadcast';
import {
  listZoneWeeklyHighlightSettings,
  upsertZoneWeeklyHighlightSettings,
} from '../../deliveryman/weeklyHighlights/zoneSettings';

export { listZoneWeeklyHighlightSettings, upsertZoneWeeklyHighlightSettings };

export async function listClosedWeeklyPeriodKeys(limit = 24): Promise<
  Array<{ week_key: string; week_starts_at: string; week_ends_at: string }>
> {
  const rows = await prisma.dm_weekly_periods.findMany({
    where: { closed_at: { not: null } },
    orderBy: { week_starts_at: 'desc' },
    take: limit,
    select: { week_key: true, week_starts_at: true, week_ends_at: true },
  });
  return rows.map((r) => ({
    week_key: r.week_key,
    week_starts_at: r.week_starts_at.toISOString(),
    week_ends_at: r.week_ends_at.toISOString(),
  }));
}

async function resolvePeriod(weekKey?: string) {
  if (weekKey?.trim()) {
    const period = await prisma.dm_weekly_periods.findUnique({ where: { week_key: weekKey.trim() } });
    if (!period) throw new Error('Weekly period not found');
    return period;
  }
  const latest = await prisma.dm_weekly_periods.findFirst({
    where: { closed_at: { not: null } },
    orderBy: { week_starts_at: 'desc' },
  });
  if (!latest) throw new Error('No closed weekly period');
  return latest;
}

export async function getAdminWeeklyHighlightsPreview(query: {
  zone_id: number;
  week_key?: string;
  recalculate?: boolean;
}) {
  const period = await resolvePeriod(query.week_key);
  const settings = await prisma.dm_zone_weekly_highlight_settings.findUnique({
    where: { zone_id: BigInt(query.zone_id) },
  });
  const fastestEnabled = settings?.fastest_highlight_enabled ?? false;

  let snapshot = await prisma.dm_weekly_zone_highlights.findUnique({
    where: {
      zone_id_period_id: {
        zone_id: BigInt(query.zone_id),
        period_id: period.id,
      },
    },
  });

  if (!snapshot || query.recalculate) {
    const metrics = await calculateWeeklyHighlightMetrics(period.id, BigInt(query.zone_id), fastestEnabled);
    snapshot = await upsertWeeklyZoneHighlightSnapshot(
      period.id,
      BigInt(query.zone_id),
      period.week_key,
      metrics
    );
  }

  const dmIds = [snapshot.most_deliveries_dm_id, snapshot.fastest_dm_id].filter(
    (id): id is bigint => id != null
  );
  const dms =
    dmIds.length > 0
      ? await prisma.delivery_men.findMany({
          where: { id: { in: dmIds } },
          select: { id: true, f_name: true, l_name: true },
        })
      : [];
  const name = (id: bigint | null) => {
    if (id == null) return null;
    const row = dms.find((d) => d.id === id);
    return row ? [row.f_name, row.l_name].filter(Boolean).join(' ') : null;
  };

  return {
    period: {
      week_key: period.week_key,
      week_starts_at: period.week_starts_at.toISOString(),
      week_ends_at: period.week_ends_at.toISOString(),
      closed_at: period.closed_at?.toISOString() ?? null,
    },
    snapshot: {
      id: Number(snapshot.id),
      highlight_public_id: snapshot.highlight_public_id,
      most_deliveries: {
        courier_name: name(snapshot.most_deliveries_dm_id),
        delivery_count: snapshot.most_deliveries_count,
        tie: snapshot.most_deliveries_tie,
      },
      fastest_delivery: snapshot.fastest_highlight_skipped
        ? { skipped: true }
        : {
            courier_name: name(snapshot.fastest_dm_id),
            duration_seconds: snapshot.fastest_duration_seconds,
            distance_km: snapshot.fastest_distance_km?.toFixed(3) ?? null,
          },
      punch_card_achievers_count: snapshot.punch_card_achievers_count,
      broadcast_status: snapshot.broadcast_status,
      broadcast_count: snapshot.broadcast_count,
      last_broadcast_at: snapshot.last_broadcast_at?.toISOString() ?? null,
      published_at: snapshot.published_at?.toISOString() ?? null,
    },
    settings: {
      auto_broadcast_enabled: settings?.auto_broadcast_enabled ?? false,
      fastest_highlight_enabled: fastestEnabled,
    },
  };
}

export async function adminBroadcastWeeklyHighlights(
  highlightId: number,
  adminId: number,
  confirm: boolean
) {
  if (!confirm) {
    return { ok: false, msg: 'Confirmation required' };
  }
  return publishAndBroadcastWeeklyHighlight(BigInt(highlightId), adminId, { manual: true });
}

export async function listAdminWeeklyHighlightsHistory(query: {
  zone_id?: number | 'all';
  page: number;
  limit: number;
}) {
  const where =
    query.zone_id && query.zone_id !== 'all' ? { zone_id: BigInt(query.zone_id) } : {};
  const [rows, total] = await Promise.all([
    prisma.dm_weekly_zone_highlights.findMany({
      where,
      orderBy: { calculated_at: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.dm_weekly_zone_highlights.count({ where }),
  ]);
  return {
    data: rows.map((r) => ({
      id: Number(r.id),
      zone_id: Number(r.zone_id),
      week_key: r.week_key,
      broadcast_status: r.broadcast_status,
      broadcast_count: r.broadcast_count,
      last_broadcast_at: r.last_broadcast_at?.toISOString() ?? null,
      published_at: r.published_at?.toISOString() ?? null,
    })),
    total,
  };
}