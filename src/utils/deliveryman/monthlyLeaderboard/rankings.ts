import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { BONUS_GRANT_STATUS, PERIOD_WINNER_STATUS } from './constants';

export type RankedCourier = {
  delivery_man_id: number;
  name: string;
  delivery_count: number;
  rank: number;
  is_tied_first: boolean;
};

/** Competition ranking: same count → same rank; next rank skips. */
export function computeCompetitionRanks(
  rows: { delivery_man_id: bigint; delivery_count: number; name: string }[]
): RankedCourier[] {
  const sorted = [...rows].sort((a, b) => {
    if (b.delivery_count !== a.delivery_count) return b.delivery_count - a.delivery_count;
    return Number(a.delivery_man_id) - Number(b.delivery_man_id);
  });

  let lastCount: number | null = null;
  let lastRank = 0;
  let position = 0;
  const out: RankedCourier[] = [];

  for (const row of sorted) {
    position += 1;
    if (lastCount === null || row.delivery_count < lastCount) {
      lastRank = position;
      lastCount = row.delivery_count;
    }
    const isFirst = lastRank === 1 && row.delivery_count > 0;
    out.push({
      delivery_man_id: Number(row.delivery_man_id),
      name: row.name,
      delivery_count: row.delivery_count,
      rank: lastRank,
      is_tied_first: isFirst,
    });
  }
  return out;
}

export async function aggregateLiveRankings(periodId: bigint): Promise<RankedCourier[]> {
  const grouped = await prisma.dm_monthly_delivery_credits.groupBy({
    by: ['delivery_man_id'],
    where: { period_id: periodId },
    _count: { _all: true },
  });

  if (!grouped.length) return [];

  const dmIds = grouped.map((g) => g.delivery_man_id);
  const dms = await prisma.delivery_men.findMany({
    where: { id: { in: dmIds } },
    select: { id: true, f_name: true, l_name: true },
  });
  const nameMap = new Map(
    dms.map((d) => [d.id, [d.f_name, d.l_name].filter(Boolean).join(' ') || `Courier ${d.id}`])
  );

  const rows = grouped.map((g) => ({
    delivery_man_id: g.delivery_man_id,
    delivery_count: g._count._all,
    name: nameMap.get(g.delivery_man_id) ?? `Courier ${g.delivery_man_id}`,
  }));

  return computeCompetitionRanks(rows);
}

export async function loadStoredRankings(periodId: bigint): Promise<RankedCourier[]> {
  const rankings = await prisma.dm_monthly_zone_rankings.findMany({
    where: { period_id: periodId },
    orderBy: [{ rank: 'asc' }, { delivery_man_id: 'asc' }],
  });
  if (!rankings.length) return [];

  const dmIds = rankings.map((r) => r.delivery_man_id);
  const dms = await prisma.delivery_men.findMany({
    where: { id: { in: dmIds } },
    select: { id: true, f_name: true, l_name: true },
  });
  const nameMap = new Map(
    dms.map((d) => [d.id, [d.f_name, d.l_name].filter(Boolean).join(' ') || `Courier ${d.id}`])
  );

  return rankings.map((r) => ({
    delivery_man_id: Number(r.delivery_man_id),
    name: nameMap.get(r.delivery_man_id) ?? `Courier ${r.delivery_man_id}`,
    delivery_count: r.delivery_count,
    rank: r.rank,
    is_tied_first: r.is_tied_first,
  }));
}

export function firstPlaceStats(rankings: RankedCourier[]) {
  const leaders = rankings.filter((r) => r.rank === 1 && r.delivery_count > 0);
  const leaderCount = leaders[0]?.delivery_count ?? 0;
  return { leaders, leaderCount };
}

export function resolveWinnerStatus(
  rankings: RankedCourier[],
  bonusEnabledSnapshot: boolean
): { winnerStatus: string; grantStatus: string; winnerDmId: number | null; winningCount: number | null } {
  const { leaders, leaderCount } = firstPlaceStats(rankings);
  if (!rankings.length || leaderCount === 0) {
    return {
      winnerStatus: PERIOD_WINNER_STATUS.no_deliveries,
      grantStatus: BONUS_GRANT_STATUS.skipped,
      winnerDmId: null,
      winningCount: null,
    };
  }
  if (!bonusEnabledSnapshot) {
    return {
      winnerStatus: PERIOD_WINNER_STATUS.bonus_disabled,
      grantStatus: BONUS_GRANT_STATUS.no_bonus,
      winnerDmId: leaders.length === 1 ? leaders[0].delivery_man_id : null,
      winningCount: leaderCount,
    };
  }
  if (leaders.length > 1) {
    return {
      winnerStatus: PERIOD_WINNER_STATUS.tie_pending_review,
      grantStatus: BONUS_GRANT_STATUS.tie_pending_review,
      winnerDmId: null,
      winningCount: leaderCount,
    };
  }
  return {
    winnerStatus: PERIOD_WINNER_STATUS.single_winner,
    grantStatus: BONUS_GRANT_STATUS.pending_approval,
    winnerDmId: leaders[0].delivery_man_id,
    winningCount: leaderCount,
  };
}