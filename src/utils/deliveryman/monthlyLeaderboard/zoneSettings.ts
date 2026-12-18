import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';

export type ZoneMonthlySettingsRow = {
  zone_id: number;
  zone_name: string;
  leaderboard_enabled: boolean;
  bonus_enabled: boolean;
  bonus_amount_nis: string;
  leaderboard_activated_at: string | null;
};

function decimalToMoneyString(d: Prisma.Decimal | number | string): string {
  return new Prisma.Decimal(d).toFixed(2);
}

export async function getZoneMonthlySettings(zoneId: number) {
  const row = await prisma.dm_zone_monthly_reward_settings.findUnique({
    where: { zone_id: BigInt(zoneId) },
  });
  return row;
}

export async function listAllZoneMonthlySettings(): Promise<ZoneMonthlySettingsRow[]> {
  const zones = await prisma.zones.findMany({
    where: { status: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  const settings = await prisma.dm_zone_monthly_reward_settings.findMany();
  const map = new Map(settings.map((s) => [Number(s.zone_id), s]));
  return zones.map((z) => {
    const s = map.get(Number(z.id));
    return {
      zone_id: Number(z.id),
      zone_name: z.name,
      leaderboard_enabled: s?.leaderboard_enabled ?? false,
      bonus_enabled: s?.bonus_enabled ?? false,
      bonus_amount_nis: decimalToMoneyString(s?.bonus_amount_nis ?? 0),
      leaderboard_activated_at: s?.leaderboard_activated_at?.toISOString() ?? null,
    };
  });
}

export async function upsertZoneMonthlySettings(input: {
  zone_id: number;
  leaderboard_enabled?: boolean;
  bonus_enabled?: boolean;
  bonus_amount_nis?: string | number;
}) {
  const now = new Date();
  const existing = await prisma.dm_zone_monthly_reward_settings.findUnique({
    where: { zone_id: BigInt(input.zone_id) },
  });

  const bonusAmount =
    input.bonus_amount_nis != null
      ? new Prisma.Decimal(input.bonus_amount_nis)
      : existing?.bonus_amount_nis ?? new Prisma.Decimal(0);

  const leaderboardEnabled =
    input.leaderboard_enabled ?? existing?.leaderboard_enabled ?? false;
  const bonusEnabled = input.bonus_enabled ?? existing?.bonus_enabled ?? false;

  let activatedAt = existing?.leaderboard_activated_at ?? null;
  if (leaderboardEnabled && !existing?.leaderboard_enabled) {
    activatedAt = now;
  }

  const row = await prisma.dm_zone_monthly_reward_settings.upsert({
    where: { zone_id: BigInt(input.zone_id) },
    create: {
      zone_id: BigInt(input.zone_id),
      leaderboard_enabled: leaderboardEnabled,
      bonus_enabled: bonusEnabled,
      bonus_amount_nis: bonusAmount,
      leaderboard_activated_at: leaderboardEnabled ? now : null,
      created_at: now,
      updated_at: now,
    },
    update: {
      leaderboard_enabled: leaderboardEnabled,
      bonus_enabled: bonusEnabled,
      bonus_amount_nis: bonusAmount,
      leaderboard_activated_at: activatedAt,
      updated_at: now,
    },
  });

  return {
    zone_id: Number(row.zone_id),
    leaderboard_enabled: row.leaderboard_enabled,
    bonus_enabled: row.bonus_enabled,
    bonus_amount_nis: decimalToMoneyString(row.bonus_amount_nis),
    leaderboard_activated_at: row.leaderboard_activated_at?.toISOString() ?? null,
  };
}