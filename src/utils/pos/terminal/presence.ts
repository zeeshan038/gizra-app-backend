import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { posTerminalOnlineThresholdMs } from './config';

export type PosPresenceStatus = 'online' | 'offline' | 'not_registered' | 'not_applicable';

export type PosTerminalAggregate = {
  terminal_count: number;
  online_terminal_count: number;
  last_seen_at: Date | null;
  last_ack_at: Date | null;
};

export type PosTerminalListRow = {
  id: string;
  terminal_id: string;
  vendor_id: string;
  app_version: string | null;
  last_seen_at: Date | null;
  last_ack_at: Date | null;
  created_at: Date;
  updated_at: Date;
  online: boolean;
};

export function computePosPresenceStatus(
  posSystem: boolean | null | undefined,
  agg: PosTerminalAggregate | undefined,
  nowMs = Date.now(),
  thresholdMs = posTerminalOnlineThresholdMs()
): PosPresenceStatus {
  if (posSystem !== true) return 'not_applicable';
  if (!agg || agg.terminal_count === 0) return 'not_registered';
  if (agg.online_terminal_count > 0) return 'online';
  return 'offline';
}

export function isTerminalOnline(
  lastSeenAt: Date | null | undefined,
  nowMs = Date.now(),
  thresholdMs = posTerminalOnlineThresholdMs()
): boolean {
  if (!lastSeenAt) return false;
  return nowMs - lastSeenAt.getTime() <= thresholdMs;
}

/** Batch aggregates for admin restaurant list (single query). */
export async function loadPosTerminalAggregatesByRestaurantIds(
  restaurantIds: number[]
): Promise<Map<number, PosTerminalAggregate>> {
  const map = new Map<number, PosTerminalAggregate>();
  if (!restaurantIds.length) return map;

  const threshold = new Date(Date.now() - posTerminalOnlineThresholdMs());

  const rows = await prisma.$queryRaw<
    Array<{
      restaurant_id: string;
      terminal_count: bigint;
      online_terminal_count: bigint;
      last_seen_at: Date | null;
      last_ack_at: Date | null;
    }>
  >`
    SELECT restaurant_id::text AS restaurant_id,
           COUNT(*)::bigint AS terminal_count,
           COUNT(*) FILTER (WHERE last_seen_at IS NOT NULL AND last_seen_at >= ${threshold})::bigint
             AS online_terminal_count,
           MAX(last_seen_at) AS last_seen_at,
           MAX(last_ack_at) AS last_ack_at
    FROM pos_terminals
    WHERE restaurant_id IN (${Prisma.join(restaurantIds)})
    GROUP BY restaurant_id
  `;

  for (const row of rows) {
    const rid = Number(row.restaurant_id);
    if (!Number.isFinite(rid)) continue;
    map.set(rid, {
      terminal_count: Number(row.terminal_count),
      online_terminal_count: Number(row.online_terminal_count),
      last_seen_at: row.last_seen_at,
      last_ack_at: row.last_ack_at,
    });
  }
  return map;
}

export async function listPosTerminalsForRestaurantAdmin(
  restaurantId: number
): Promise<{ pos_system: boolean; terminals: PosTerminalListRow[] } | null> {
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { pos_system: true },
  });
  if (!restaurant) return null;

  const nowMs = Date.now();
  const thresholdMs = posTerminalOnlineThresholdMs();

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      terminal_id: string;
      vendor_id: string;
      app_version: string | null;
      last_seen_at: Date | null;
      last_ack_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>
  >`
    SELECT id::text AS id, terminal_id, vendor_id::text AS vendor_id, app_version,
           last_seen_at, last_ack_at, created_at, updated_at
    FROM pos_terminals
    WHERE restaurant_id = CAST(${String(restaurantId)} AS numeric)
    ORDER BY last_seen_at DESC NULLS LAST, terminal_id ASC
  `;

  const terminals: PosTerminalListRow[] = rows.map((r) => ({
    ...r,
    online: isTerminalOnline(r.last_seen_at, nowMs, thresholdMs),
  }));

  return {
    pos_system: restaurant.pos_system === true,
    terminals,
  };
}