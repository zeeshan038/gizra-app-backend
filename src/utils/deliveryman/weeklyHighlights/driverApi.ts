import prisma from '../../../config/database';
import { ISRAEL_TIMEZONE } from '../weeklyTarget/constants';

export async function getDriverWeeklyHighlightsPayload(deliveryManId: number) {
  const dm = await prisma.delivery_men.findUnique({
    where: { id: BigInt(deliveryManId) },
    select: { zone_id: true },
  });
  if (!dm?.zone_id) {
    return { feature_available: false, reason: 'no_zone' };
  }
  const zoneId = BigInt(Number(dm.zone_id));

  const highlight = await prisma.dm_weekly_zone_highlights.findFirst({
    where: {
      zone_id: zoneId,
      published_at: { not: null },
    },
    orderBy: { published_at: 'desc' },
  });

  if (!highlight) {
    return { feature_available: true, highlight: null, timezone: ISRAEL_TIMEZONE };
  }

  const ack = await prisma.dm_weekly_highlight_acknowledgements.findUnique({
    where: {
      highlight_id_delivery_man_id: {
        highlight_id: highlight.id,
        delivery_man_id: BigInt(deliveryManId),
      },
    },
  });

  const dmNames = new Map<number, string>();
  const ids = [highlight.most_deliveries_dm_id, highlight.fastest_dm_id].filter(
    (id): id is bigint => id != null
  );
  if (ids.length) {
    const rows = await prisma.delivery_men.findMany({
      where: { id: { in: ids } },
      select: { id: true, f_name: true, l_name: true },
    });
    for (const r of rows) {
      dmNames.set(Number(r.id), [r.f_name, r.l_name].filter(Boolean).join(' ') || `Courier ${r.id}`);
    }
  }

  return {
    feature_available: true,
    timezone: ISRAEL_TIMEZONE,
    highlight: {
      id: highlight.highlight_public_id,
      internal_id: Number(highlight.id),
      zone_id: Number(highlight.zone_id),
      week_key: highlight.week_key,
      period_id: Number(highlight.period_id),
      published_at: highlight.published_at?.toISOString() ?? null,
      acknowledged: ack != null,
      acknowledged_at: ack?.acknowledged_at.toISOString() ?? null,
      metrics: {
        most_deliveries: highlight.most_deliveries_dm_id
          ? {
              courier_name: dmNames.get(Number(highlight.most_deliveries_dm_id)) ?? null,
              delivery_count: highlight.most_deliveries_count,
              tie: highlight.most_deliveries_tie,
            }
          : null,
        fastest_delivery: highlight.fastest_highlight_skipped
          ? null
          : highlight.fastest_duration_seconds != null
            ? {
                courier_name:
                  highlight.fastest_dm_id != null
                    ? dmNames.get(Number(highlight.fastest_dm_id)) ?? null
                    : null,
                duration_seconds: highlight.fastest_duration_seconds,
                distance_km: highlight.fastest_distance_km?.toFixed(3) ?? null,
              }
            : null,
        punch_card_achievers_count: highlight.punch_card_achievers_count,
      },
      broadcast_status: highlight.broadcast_status,
    },
  };
}

export async function acknowledgeDriverWeeklyHighlight(
  deliveryManId: number,
  publicHighlightId: string
): Promise<{ ok: boolean; msg?: string }> {
  const dm = await prisma.delivery_men.findUnique({
    where: { id: BigInt(deliveryManId) },
    select: { zone_id: true },
  });
  if (!dm?.zone_id) return { ok: false, msg: 'No zone' };

  const highlight = await prisma.dm_weekly_zone_highlights.findUnique({
    where: { highlight_public_id: publicHighlightId },
  });
  if (!highlight || highlight.published_at == null) {
    return { ok: false, msg: 'Highlight not found' };
  }
  if (BigInt(Number(dm.zone_id)) !== highlight.zone_id) {
    return { ok: false, msg: 'Zone mismatch' };
  }

  await prisma.dm_weekly_highlight_acknowledgements.upsert({
    where: {
      highlight_id_delivery_man_id: {
        highlight_id: highlight.id,
        delivery_man_id: BigInt(deliveryManId),
      },
    },
    create: {
      highlight_id: highlight.id,
      delivery_man_id: BigInt(deliveryManId),
    },
    update: {},
  });

  return { ok: true };
}