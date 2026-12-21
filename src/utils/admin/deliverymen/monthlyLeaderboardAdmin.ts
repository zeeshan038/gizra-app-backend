import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import {
  approveMonthlyBonusGrant,
  creditApprovedMonthlyBonusGrant,
} from '../../deliveryman/monthlyLeaderboard/bonusCredit';
import { BONUS_GRANT_STATUS } from '../../deliveryman/monthlyLeaderboard/constants';
import { resolveMonthlyPeriod } from '../../deliveryman/monthlyLeaderboard/periods';
import {
  aggregateLiveRankings,
  firstPlaceStats,
  loadStoredRankings,
} from '../../deliveryman/monthlyLeaderboard/rankings';
import {
  listAllZoneMonthlySettings,
  upsertZoneMonthlySettings,
} from '../../deliveryman/monthlyLeaderboard/zoneSettings';
import { ISRAEL_TIMEZONE } from '../../deliveryman/monthlyLeaderboard/constants';

export { listAllZoneMonthlySettings, upsertZoneMonthlySettings };

export async function listAdminMonthlyLeaderboard(query: {
  zone_id: number;
  month_key?: string;
  page: number;
  limit: number;
}) {
  const period = await resolveMonthlyPeriod(query.zone_id, query.month_key);
  if (!period) {
    return {
      period: null,
      data: [],
      total: 0,
      timezone: ISRAEL_TIMEZONE,
    };
  }

  const rankings =
    period.finalized_at != null
      ? await loadStoredRankings(period.id)
      : await aggregateLiveRankings(period.id);

  const skip = (query.page - 1) * query.limit;
  const pageRows = rankings.slice(skip, skip + query.limit);
  const { leaders, leaderCount } = firstPlaceStats(rankings);

  return {
    period: {
      id: Number(period.id),
      zone_id: Number(period.zone_id),
      month_key: period.month_key,
      month_starts_at: period.month_starts_at.toISOString(),
      month_ends_at: period.month_ends_at.toISOString(),
      finalized_at: period.finalized_at?.toISOString() ?? null,
      winner_status: period.winner_status,
      bonus_enabled_snapshot: period.bonus_enabled_snapshot,
      bonus_amount_nis: period.bonus_amount_nis_snapshot.toFixed(2),
      grant_status: period.bonus_grant?.status ?? null,
      leader_delivery_count: leaderCount,
      tied_first_count: leaders.length,
    },
    data: pageRows.map((r) => ({
      delivery_man_id: r.delivery_man_id,
      name: r.name,
      rank: r.rank,
      completed_deliveries: r.delivery_count,
      is_winner: r.rank === 1 && r.delivery_count > 0,
      winner_badge:
        period.winner_status === 'single_winner' &&
        r.rank === 1 &&
        period.bonus_grant?.delivery_man_id != null &&
        Number(period.bonus_grant.delivery_man_id) === r.delivery_man_id,
    })),
    total: rankings.length,
    timezone: ISRAEL_TIMEZONE,
  };
}

export async function listAdminMonthlyWinners(query: {
  zone_id?: number | 'all';
  page: number;
  limit: number;
}) {
  const where: Prisma.dm_monthly_zone_periodsWhereInput = {
    finalized_at: { not: null },
    winner_status: { not: null },
  };
  if (query.zone_id && query.zone_id !== 'all') {
    where.zone_id = BigInt(query.zone_id);
  }

  const [rows, total] = await Promise.all([
    prisma.dm_monthly_zone_periods.findMany({
      where,
      orderBy: [{ month_starts_at: 'desc' }, { zone_id: 'asc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: { bonus_grant: true },
    }),
    prisma.dm_monthly_zone_periods.count({ where }),
  ]);

  const zoneIds = [...new Set(rows.map((r) => Number(r.zone_id)))];
  const zones = await prisma.zones.findMany({
    where: { id: { in: zoneIds.map((id) => BigInt(id)) } },
    select: { id: true, name: true },
  });
  const zoneMap = new Map(zones.map((z) => [Number(z.id), z.name]));

  return {
    data: rows.map((p) => ({
      period_id: Number(p.id),
      zone_id: Number(p.zone_id),
      zone_name: zoneMap.get(Number(p.zone_id)) ?? '',
      month_key: p.month_key,
      winner_status: p.winner_status,
      winning_delivery_count: p.bonus_grant?.winning_delivery_count ?? null,
      bonus_amount_nis: p.bonus_amount_nis_snapshot.toFixed(2),
      grant_status: p.bonus_grant?.status ?? null,
      winner_delivery_man_id: p.bonus_grant?.delivery_man_id
        ? Number(p.bonus_grant.delivery_man_id)
        : null,
      finalized_at: p.finalized_at?.toISOString() ?? null,
    })),
    total,
  };
}

export async function listAdminPendingMonthlyRewards(query: { page: number; limit: number }) {
  const where = {
    status: {
      in: [
        BONUS_GRANT_STATUS.pending_approval,
        BONUS_GRANT_STATUS.tie_pending_review,
        BONUS_GRANT_STATUS.approved,
      ],
    },
  };

  const [grants, total] = await Promise.all([
    prisma.dm_monthly_bonus_grants.findMany({
      where,
      orderBy: { created_at: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: { period: true },
    }),
    prisma.dm_monthly_bonus_grants.count({ where }),
  ]);

  const zoneIds = grants.map((g) => Number(g.period.zone_id));
  const zones = await prisma.zones.findMany({
    where: { id: { in: [...new Set(zoneIds)].map((id) => BigInt(id)) } },
    select: { id: true, name: true },
  });
  const zoneMap = new Map(zones.map((z) => [Number(z.id), z.name]));

  const dmIds = grants
    .map((g) => (g.delivery_man_id != null ? Number(g.delivery_man_id) : null))
    .filter((id): id is number => id != null);
  const dms = await prisma.delivery_men.findMany({
    where: { id: { in: dmIds.map((id) => BigInt(id)) } },
    select: { id: true, f_name: true, l_name: true },
  });
  const nameMap = new Map(
    dms.map((d) => [Number(d.id), [d.f_name, d.l_name].filter(Boolean).join(' ')])
  );

  return {
    data: grants.map((g) => ({
      id: Number(g.id),
      period_id: Number(g.period_id),
      zone_id: Number(g.period.zone_id),
      zone_name: zoneMap.get(Number(g.period.zone_id)) ?? '',
      month_key: g.period.month_key,
      status: g.status,
      delivery_man_id: g.delivery_man_id ? Number(g.delivery_man_id) : null,
      courier_name: g.delivery_man_id ? nameMap.get(Number(g.delivery_man_id)) ?? null : null,
      winning_delivery_count: g.winning_delivery_count,
      bonus_amount_nis: g.bonus_amount_nis.toFixed(2),
      approved_at: g.approved_at?.toISOString() ?? null,
      credited_at: g.credited_at?.toISOString() ?? null,
    })),
    total,
  };
}

export async function adminApproveMonthlyBonus(input: {
  grant_id: number;
  admin_id: number;
  delivery_man_id?: number;
  admin_notes?: string;
  credit_now?: boolean;
}) {
  const approve = await approveMonthlyBonusGrant(
    input.grant_id,
    input.admin_id,
    input.delivery_man_id,
    input.admin_notes
  );
  if (!approve.ok) return approve;

  if (input.credit_now) {
    const credit = await creditApprovedMonthlyBonusGrant(input.grant_id);
    return { ok: credit.ok, msg: credit.msg, wallet_transaction_id: credit.wallet_transaction_id };
  }
  return { ok: true };
}

export async function adminCreditMonthlyBonus(grantId: number) {
  return creditApprovedMonthlyBonusGrant(grantId);
}