import prisma from '../../../config/database';

export async function listZoneWeeklyHighlightSettings() {
  const zones = await prisma.zones.findMany({
    where: { status: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  const rows = await prisma.dm_zone_weekly_highlight_settings.findMany();
  const map = new Map(rows.map((r) => [Number(r.zone_id), r]));
  return zones.map((z) => {
    const s = map.get(Number(z.id));
    return {
      zone_id: Number(z.id),
      zone_name: z.name,
      auto_broadcast_enabled: s?.auto_broadcast_enabled ?? false,
      fastest_highlight_enabled: s?.fastest_highlight_enabled ?? false,
      highlights_activated_at: s?.highlights_activated_at?.toISOString() ?? null,
    };
  });
}

export async function upsertZoneWeeklyHighlightSettings(input: {
  zone_id: number;
  auto_broadcast_enabled?: boolean;
  fastest_highlight_enabled?: boolean;
}) {
  const now = new Date();
  const existing = await prisma.dm_zone_weekly_highlight_settings.findUnique({
    where: { zone_id: BigInt(input.zone_id) },
  });
  const auto = input.auto_broadcast_enabled ?? existing?.auto_broadcast_enabled ?? false;
  const fastest = input.fastest_highlight_enabled ?? existing?.fastest_highlight_enabled ?? false;
  let activatedAt = existing?.highlights_activated_at ?? null;
  if ((auto || fastest) && !existing?.highlights_activated_at) {
    activatedAt = now;
  }

  const row = await prisma.dm_zone_weekly_highlight_settings.upsert({
    where: { zone_id: BigInt(input.zone_id) },
    create: {
      zone_id: BigInt(input.zone_id),
      auto_broadcast_enabled: auto,
      fastest_highlight_enabled: fastest,
      highlights_activated_at: activatedAt,
      created_at: now,
      updated_at: now,
    },
    update: {
      auto_broadcast_enabled: auto,
      fastest_highlight_enabled: fastest,
      highlights_activated_at: activatedAt,
      updated_at: now,
    },
  });

  return {
    zone_id: Number(row.zone_id),
    auto_broadcast_enabled: row.auto_broadcast_enabled,
    fastest_highlight_enabled: row.fastest_highlight_enabled,
    highlights_activated_at: row.highlights_activated_at?.toISOString() ?? null,
  };
}