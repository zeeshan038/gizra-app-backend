import prisma from '../../../config/database';
import { ISRAEL_TIMEZONE } from './constants';
import { getWeeklyTargetConfig } from './config';
import { israelWeekBoundsForInstant, firstEnforceableWeekStartsAt } from './israelWeek';
import {
  driverCountsDeliveriesInPeriod,
  driverFirstCountingWeekStartsAt,
  isDriverExemptForPeriod,
  isDriverInWeeklyProgram,
} from './eligibility';
import { getCurrentWeeklyPeriod } from './periods';
import { getActiveWeeklyTargetRestriction } from './restrictions';

export async function buildDriverWeeklyTargetPayload(deliveryManId: number) {
  const config = await getWeeklyTargetConfig();
  const dm = await prisma.delivery_men.findUnique({
    where: { id: BigInt(deliveryManId) },
    select: {
      id: true,
      type: true,
      earning: true,
      application_status: true,
      status: true,
      created_at: true,
      zone_id: true,
    },
  });

  const bounds = israelWeekBoundsForInstant(new Date());
  const period = await getCurrentWeeklyPeriod();
  const inProgram = dm ? isDriverInWeeklyProgram(dm) : false;

  const perf = await prisma.dm_weekly_performance.findUnique({
    where: {
      period_id_delivery_man_id: {
        period_id: period.id,
        delivery_man_id: BigInt(deliveryManId),
      },
    },
  });

  const completed = perf?.delivery_count ?? 0;
  const target = period.target_deliveries;
  const remaining = Math.max(0, target - completed);

  const graceStarts = dm ? driverFirstCountingWeekStartsAt(dm) : null;
  const countingThisWeek =
    dm != null &&
    inProgram &&
    driverCountsDeliveriesInPeriod(dm, period.week_starts_at, period.week_ends_at);

  const exempt = await isDriverExemptForPeriod(
    deliveryManId,
    period.week_starts_at,
    period.week_ends_at
  );

  const activeRestriction = await getActiveWeeklyTargetRestriction(deliveryManId);

  let failedWeek: {
    week_key: string;
    target_deliveries: number;
    completed_deliveries: number;
    period_starts_at: string;
    period_ends_at: string;
  } | null = null;

  if (activeRestriction?.period_id != null) {
    const failedPeriod = await prisma.dm_weekly_periods.findUnique({
      where: { id: activeRestriction.period_id },
    });
    const failedPerf = await prisma.dm_weekly_performance.findUnique({
      where: {
        period_id_delivery_man_id: {
          period_id: activeRestriction.period_id,
          delivery_man_id: BigInt(deliveryManId),
        },
      },
    });
    if (failedPeriod) {
      failedWeek = {
        week_key: failedPeriod.week_key,
        target_deliveries: failedPeriod.target_deliveries,
        completed_deliveries: failedPerf?.delivery_count ?? 0,
        period_starts_at: failedPeriod.week_starts_at.toISOString(),
        period_ends_at: failedPeriod.week_ends_at.toISOString(),
      };
    }
  }

  const enforceableFrom =
    config.featureActivatedAt != null
      ? firstEnforceableWeekStartsAt(config.featureActivatedAt).toISOString()
      : null;

  return {
    feature_enabled: config.featureEnabled,
    enforcement_enabled: config.enforcementEnabled,
    monitoring_only: config.featureEnabled && !config.enforcementEnabled,
    timezone: ISRAEL_TIMEZONE,
    week_key: period.week_key,
    week_starts_at: period.week_starts_at.toISOString(),
    week_ends_at: period.week_ends_at.toISOString(),
    next_reset_at: bounds.weekEndsAt.toISOString(),
    target_deliveries: target,
    completed_deliveries: completed,
    remaining_deliveries: remaining,
    target_met: completed >= target,
    in_program: inProgram,
    counting_this_week: countingThisWeek,
    grace: {
      first_counting_week_starts_at: graceStarts?.toISOString() ?? null,
    },
    exempt_this_week: exempt,
    restriction: activeRestriction
      ? {
          active: true,
          restriction_type: 'weekly_delivery_target',
          locked_at: activeRestriction.locked_at.toISOString(),
          explanation_submitted: Boolean(activeRestriction.explanation_submitted_at),
          explanation_submitted_at: activeRestriction.explanation_submitted_at?.toISOString() ?? null,
        }
      : {
          active: false,
          restriction_type: null,
          locked_at: null,
          explanation_submitted: false,
          explanation_submitted_at: null,
        },
    failed_week: failedWeek,
    first_enforceable_week_starts_at: enforceableFrom,
  };
}