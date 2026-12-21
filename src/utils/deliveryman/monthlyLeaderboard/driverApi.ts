import prisma from '../../../config/database';
import { ISRAEL_TIMEZONE } from './constants';
import { isDriverEligibleForMonthlyLeaderboard } from './eligibility';
import { israelMonthBoundsForInstant } from './israelMonth';
import { getCurrentMonthBounds, resolveMonthlyPeriod } from './periods';
import { listAllZoneMonthlySettings } from './zoneSettings';
import {
  aggregateLiveRankings,
  firstPlaceStats,
  loadStoredRankings,
} from './rankings';

const TOP_LIMIT = 10;

export async function buildDriverMonthlyLeaderboardPayload(
  deliveryManId: number,
  monthKey?: string
) {
  const dm = await prisma.delivery_men.findUnique({
    where: { id: BigInt(deliveryManId) },
    select: {
      id: true,
      type: true,
      application_status: true,
      status: true,
      zone_id: true,
    },
  });

  if (!dm || !dm.zone_id) {
    return {
      feature_enabled: false,
      reason: 'no_zone',
      timezone: ISRAEL_TIMEZONE,
    };
  }

  const zoneId = Number(dm.zone_id);
  const settings = await prisma.dm_zone_monthly_reward_settings.findUnique({
    where: { zone_id: BigInt(zoneId) },
  });

  const bounds = monthKey ? null : await getCurrentMonthBounds();
  const resolvedMonthKey = monthKey?.trim() || bounds?.monthKey;
  if (!resolvedMonthKey) {
    return { feature_enabled: false, reason: 'invalid_month', timezone: ISRAEL_TIMEZONE };
  }

  const period = await resolveMonthlyPeriod(zoneId, resolvedMonthKey);
  const featureEnabled = settings?.leaderboard_enabled ?? false;

  if (!featureEnabled) {
    return {
      feature_enabled: false,
      leaderboard_enabled: false,
      zone_id: zoneId,
      month_key: resolvedMonthKey,
      timezone: ISRAEL_TIMEZONE,
    };
  }

  const monthStarts = period?.month_starts_at?.toISOString() ?? bounds?.monthStartsAt.toISOString();
  const monthEnds = period?.month_ends_at?.toISOString() ?? bounds?.monthEndsAt.toISOString();

  const rankings =
    period?.finalized_at != null
      ? await loadStoredRankings(period.id)
      : period
        ? await aggregateLiveRankings(period.id)
        : [];

  const top = rankings.slice(0, TOP_LIMIT).map((r) => ({
    rank: r.rank,
    name: r.name,
    delivery_count: r.delivery_count,
    is_you: r.delivery_man_id === deliveryManId,
    winner_badge: r.rank === 1 && r.delivery_count > 0,
  }));

  const self = rankings.find((r) => r.delivery_man_id === deliveryManId);
  const { leaderCount } = firstPlaceStats(rankings);
  const selfCount = self?.delivery_count ?? 0;
  const selfRank = self?.rank ?? null;
  const gapToFirst =
    leaderCount > 0 && selfCount < leaderCount ? leaderCount - selfCount : 0;

  const bonusAmount = period
    ? period.bonus_amount_nis_snapshot.toFixed(2)
    : settings?.bonus_amount_nis.toFixed(2) ?? '0.00';

  const prevBounds = israelMonthBoundsForInstant(
    new Date((period?.month_starts_at ?? bounds!.monthStartsAt).getTime() - 1)
  );
  const prevPeriod = await resolveMonthlyPeriod(zoneId, prevBounds.monthKey);
  const prevRankings =
    prevPeriod?.finalized_at != null
      ? await loadStoredRankings(prevPeriod.id)
      : prevPeriod
        ? await aggregateLiveRankings(prevPeriod.id)
        : [];
  const prevSelf = prevRankings.find((r) => r.delivery_man_id === deliveryManId);

  return {
    feature_enabled: true,
    leaderboard_enabled: settings?.leaderboard_enabled ?? false,
    bonus_enabled: period?.bonus_enabled_snapshot ?? settings?.bonus_enabled ?? false,
    zone_id: zoneId,
    month_key: resolvedMonthKey,
    month_starts_at: monthStarts,
    month_ends_at: monthEnds,
    timezone: ISRAEL_TIMEZONE,
    top_couriers: top,
    self: {
      rank: selfRank,
      delivery_count: selfCount,
      leader_delivery_count: leaderCount,
      gap_to_first: gapToFirst,
      in_program: isDriverEligibleForMonthlyLeaderboard(dm),
    },
    bonus_amount_nis: bonusAmount,
    period_finalized: period?.finalized_at != null,
    winner_status: period?.winner_status ?? null,
    bonus_grant_status: period?.bonus_grant?.status ?? null,
    previous_month: prevPeriod
      ? {
          month_key: prevBounds.monthKey,
          self_rank: prevSelf?.rank ?? null,
          self_delivery_count: prevSelf?.delivery_count ?? 0,
          finalized: prevPeriod.finalized_at != null,
          winner_status: prevPeriod.winner_status,
        }
      : null,
    refresh_hint:
      'Poll this endpoint after marking an order delivered; counts use delivered_at in Asia/Jerusalem.',
  };
}