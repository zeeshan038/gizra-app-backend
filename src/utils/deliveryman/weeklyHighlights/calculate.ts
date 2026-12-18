import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import {
  MAX_FASTEST_DURATION_SECONDS,
  MIN_FASTEST_DELIVERY_DISTANCE_KM,
  MIN_FASTEST_DURATION_SECONDS,
  HIGHLIGHT_BROADCAST_STATUS,
} from './constants';

export type WeeklyHighlightMetrics = {
  most_deliveries_dm_id: number | null;
  most_deliveries_count: number | null;
  most_deliveries_tie: boolean;
  fastest_order_id: number | null;
  fastest_dm_id: number | null;
  fastest_duration_seconds: number | null;
  fastest_distance_km: string | null;
  fastest_highlight_skipped: boolean;
  punch_card_achievers_count: number;
};

export async function calculateWeeklyHighlightMetrics(
  periodId: bigint,
  zoneId: bigint,
  fastestEnabled: boolean
): Promise<WeeklyHighlightMetrics> {
  const credits = await prisma.dm_weekly_delivery_credits.findMany({
    where: { period_id: periodId },
    select: { delivery_man_id: true, order_id: true },
  });

  const orderIds = credits.map((c) => c.order_id);
  const orders =
    orderIds.length > 0
      ? await prisma.orders.findMany({
          where: { id: { in: orderIds } },
          select: {
            id: true,
            zone_id: true,
            restaurant_id: true,
            delivery_man_id: true,
            order_type: true,
            order_status: true,
            picked_up: true,
            delivered: true,
            distance: true,
          },
        })
      : [];

  const restIds = [...new Set(orders.map((o) => Number(o.restaurant_id)))];
  const restaurants =
    restIds.length > 0
      ? await prisma.restaurants.findMany({
          where: { id: { in: restIds.map((id) => BigInt(id)) } },
          select: { id: true, zone_id: true },
        })
      : [];
  const restZone = new Map(restaurants.map((r) => [r.id.toString(), r.zone_id]));

  const zoneOfOrder = (o: (typeof orders)[0]): bigint | null => {
    if (o.zone_id != null) return BigInt(Number(o.zone_id));
    const z = restZone.get(BigInt(Number(o.restaurant_id)).toString());
    return z != null ? BigInt(Number(z)) : null;
  };

  const orderMap = new Map(orders.map((o) => [o.id.toString(), o]));

  const counts = new Map<string, number>();
  for (const c of credits) {
    const o = orderMap.get(c.order_id.toString());
    if (!o) continue;
    const z = zoneOfOrder(o);
    if (z == null || z !== zoneId) continue;
    const dmKey = c.delivery_man_id.toString();
    counts.set(dmKey, (counts.get(dmKey) ?? 0) + 1);
  }

  let mostDm: number | null = null;
  let mostCount: number | null = null;
  let tie = false;
  if (counts.size > 0) {
    const max = Math.max(...counts.values());
    const leaders = [...counts.entries()].filter(([, n]) => n === max);
    tie = leaders.length > 1;
    mostDm = Number(leaders[0][0]);
    mostCount = max;
  }

  let fastestOrderId: number | null = null;
  let fastestDm: number | null = null;
  let fastestSec: number | null = null;
  let fastestDist: string | null = null;
  let fastestSkipped = !fastestEnabled;

  if (fastestEnabled) {
    let bestMs = Infinity;
    for (const o of orders) {
      if (o.order_status !== 'delivered' || o.order_type === 'pos') continue;
      const z = zoneOfOrder(o);
      if (z == null || z !== zoneId) continue;
      const distKm = o.distance ?? 0;
      if (distKm < MIN_FASTEST_DELIVERY_DISTANCE_KM) continue;
      if (!o.picked_up || !o.delivered) continue;
      const ms = o.delivered.getTime() - o.picked_up.getTime();
      const sec = Math.floor(ms / 1000);
      if (sec < MIN_FASTEST_DURATION_SECONDS || sec > MAX_FASTEST_DURATION_SECONDS) continue;
      if (ms < bestMs) {
        bestMs = ms;
        fastestOrderId = Number(o.id);
        fastestDm = o.delivery_man_id != null ? Number(o.delivery_man_id) : null;
        fastestSec = sec;
        fastestDist = distKm.toFixed(3);
      }
    }
    if (fastestOrderId == null) fastestSkipped = true;
  }

  const perfRows = await prisma.dm_weekly_performance.findMany({
    where: { period_id: periodId, target_met: true },
    select: { delivery_man_id: true },
  });
  const achieverDmIds = perfRows.map((p) => p.delivery_man_id);
  const achievers =
    achieverDmIds.length > 0
      ? await prisma.delivery_men.count({
          where: { id: { in: achieverDmIds }, zone_id: Number(zoneId) },
        })
      : 0;

  return {
    most_deliveries_dm_id: mostDm,
    most_deliveries_count: mostCount,
    most_deliveries_tie: tie,
    fastest_order_id: fastestOrderId,
    fastest_dm_id: fastestDm,
    fastest_duration_seconds: fastestSec,
    fastest_distance_km: fastestDist,
    fastest_highlight_skipped: fastestSkipped,
    punch_card_achievers_count: achievers,
  };
}

export async function upsertWeeklyZoneHighlightSnapshot(
  periodId: bigint,
  zoneId: bigint,
  weekKey: string,
  metrics: WeeklyHighlightMetrics
) {
  const now = new Date();
  const existing = await prisma.dm_weekly_zone_highlights.findUnique({
    where: {
      zone_id_period_id: { zone_id: zoneId, period_id: periodId },
    },
  });

  return prisma.dm_weekly_zone_highlights.upsert({
    where: {
      zone_id_period_id: { zone_id: zoneId, period_id: periodId },
    },
    create: {
      zone_id: zoneId,
      period_id: periodId,
      week_key: weekKey,
      highlight_public_id: randomUUID(),
      most_deliveries_dm_id:
        metrics.most_deliveries_dm_id != null ? BigInt(metrics.most_deliveries_dm_id) : null,
      most_deliveries_count: metrics.most_deliveries_count,
      most_deliveries_tie: metrics.most_deliveries_tie,
      fastest_order_id: metrics.fastest_order_id != null ? BigInt(metrics.fastest_order_id) : null,
      fastest_dm_id: metrics.fastest_dm_id != null ? BigInt(metrics.fastest_dm_id) : null,
      fastest_duration_seconds: metrics.fastest_duration_seconds,
      fastest_distance_km:
        metrics.fastest_distance_km != null
          ? new Prisma.Decimal(metrics.fastest_distance_km)
          : null,
      fastest_highlight_skipped: metrics.fastest_highlight_skipped,
      punch_card_achievers_count: metrics.punch_card_achievers_count,
      calculated_at: now,
      broadcast_status: HIGHLIGHT_BROADCAST_STATUS.calculated,
      created_at: now,
      updated_at: now,
    },
    update: existing?.published_at
      ? { updated_at: now }
      : {
          most_deliveries_dm_id:
            metrics.most_deliveries_dm_id != null ? BigInt(metrics.most_deliveries_dm_id) : null,
          most_deliveries_count: metrics.most_deliveries_count,
          most_deliveries_tie: metrics.most_deliveries_tie,
          fastest_order_id:
            metrics.fastest_order_id != null ? BigInt(metrics.fastest_order_id) : null,
          fastest_dm_id: metrics.fastest_dm_id != null ? BigInt(metrics.fastest_dm_id) : null,
          fastest_duration_seconds: metrics.fastest_duration_seconds,
          fastest_distance_km:
            metrics.fastest_distance_km != null
              ? new Prisma.Decimal(metrics.fastest_distance_km)
              : null,
          fastest_highlight_skipped: metrics.fastest_highlight_skipped,
          punch_card_achievers_count: metrics.punch_card_achievers_count,
          calculated_at: now,
          updated_at: now,
        },
  });
}

export async function getZoneIdsWithWeeklyCreditsInPeriod(periodId: bigint): Promise<bigint[]> {
  const credits = await prisma.dm_weekly_delivery_credits.findMany({
    where: { period_id: periodId },
    select: { order_id: true },
  });
  const orderIds = credits.map((c) => c.order_id);
  if (!orderIds.length) return [];

  const orders = await prisma.orders.findMany({
    where: { id: { in: orderIds } },
    select: { zone_id: true, restaurant_id: true },
  });

  const zoneSet = new Set<string>();
  for (const o of orders) {
    const z =
      o.zone_id != null
        ? BigInt(Number(o.zone_id))
        : (
            await prisma.restaurants.findFirst({
              where: { id: BigInt(Number(o.restaurant_id)) },
              select: { zone_id: true },
            })
          )?.zone_id;
    if (z != null) zoneSet.add(z.toString());
  }
  return [...zoneSet].map((s) => BigInt(s));
}