import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { ISRAEL_TIMEZONE, WEEKLY_RESTRICTION_TYPE } from '../../deliveryman/weeklyTarget/constants';
import { getWeeklyTargetConfig, updateWeeklyTargetSettings } from '../../deliveryman/weeklyTarget/config';
import { israelWeekBoundsForInstant } from '../../deliveryman/weeklyTarget/israelWeek';
import { getCurrentWeeklyPeriod } from '../../deliveryman/weeklyTarget/periods';

export async function getAdminWeeklyTargetSettings() {
  const config = await getWeeklyTargetConfig();
  const bounds = israelWeekBoundsForInstant(new Date());
  return {
    feature_enabled: config.featureEnabled,
    enforcement_enabled: config.enforcementEnabled,
    monitoring_only: config.featureEnabled && !config.enforcementEnabled,
    target_deliveries: config.targetDeliveries,
    timezone: ISRAEL_TIMEZONE,
    next_reset_at: bounds.weekEndsAt.toISOString(),
    feature_activated_at: config.featureActivatedAt?.toISOString() ?? null,
    settings_note:
      'Target delivery changes apply to newly opened weekly periods. Feature toggles take effect immediately; auto-lock applies only from the first full enforceable week after activation.',
  };
}

export async function patchAdminWeeklyTargetSettings(body: {
  feature_enabled?: boolean;
  enforcement_enabled?: boolean;
  target_deliveries?: number;
}) {
  await updateWeeklyTargetSettings({
    featureEnabled: body.feature_enabled,
    enforcementEnabled: body.enforcement_enabled,
    targetDeliveries: body.target_deliveries,
  });
  return getAdminWeeklyTargetSettings();
}

async function resolvePeriod(weekKey?: string) {
  if (weekKey?.trim()) {
    const period = await prisma.dm_weekly_periods.findUnique({
      where: { week_key: weekKey.trim() },
    });
    if (!period) throw new Error('Weekly period not found');
    return period;
  }
  return getCurrentWeeklyPeriod();
}

function dmSearchWhere(search?: string): Prisma.delivery_menWhereInput | undefined {
  const tokens = search?.trim() ? search.trim().split(/\s+/).filter(Boolean) : [];
  if (!tokens.length) return undefined;
  return {
    OR: tokens.flatMap((t) => [
      { f_name: { contains: t, mode: 'insensitive' } },
      { l_name: { contains: t, mode: 'insensitive' } },
      { phone: { contains: t, mode: 'insensitive' } },
    ]),
  };
}

export async function listAdminWeeklyPerformance(query: {
  week_key?: string;
  zone_id?: number | 'all';
  search?: string;
  page: number;
  limit: number;
}) {
  const period = await resolvePeriod(query.week_key);
  const and: Prisma.delivery_menWhereInput[] = [
    { type: 'zone_wise' },
    { earning: true },
    { application_status: 'approved' },
  ];
  const searchWhere = dmSearchWhere(query.search);
  if (searchWhere) and.push(searchWhere);
  if (query.zone_id && query.zone_id !== 'all') {
    and.push({ zone_id: query.zone_id });
  }

  const where: Prisma.delivery_menWhereInput = { AND: and };
  const skip = (query.page - 1) * query.limit;

  const [dms, total] = await Promise.all([
    prisma.delivery_men.findMany({
      where,
      orderBy: { id: 'desc' },
      skip,
      take: query.limit,
      select: {
        id: true,
        f_name: true,
        l_name: true,
        phone: true,
        zone_id: true,
      },
    }),
    prisma.delivery_men.count({ where }),
  ]);

  const dmIds = dms.map((d) => d.id);
  const perfs =
    dmIds.length > 0
      ? await prisma.dm_weekly_performance.findMany({
          where: { period_id: period.id, delivery_man_id: { in: dmIds } },
        })
      : [];
  const perfMap = new Map(perfs.map((p) => [p.delivery_man_id.toString(), p]));

  const zoneIds = [
    ...new Set(dms.map((d) => (d.zone_id != null ? Number(d.zone_id) : null)).filter(Boolean)),
  ] as number[];
  const zones =
    zoneIds.length > 0
      ? await prisma.zones.findMany({
          where: { id: { in: zoneIds.map((id) => BigInt(id)) } },
          select: { id: true, name: true },
        })
      : [];
  const zoneMap = new Map(zones.map((z) => [Number(z.id), z.name]));

  const data = dms.map((dm) => {
    const perf = perfMap.get(dm.id.toString());
    const completed = perf?.delivery_count ?? 0;
    const target = period.target_deliveries;
    return {
      delivery_man_id: Number(dm.id),
      name: [dm.f_name, dm.l_name].filter(Boolean).join(' '),
      phone: dm.phone,
      zone_id: dm.zone_id != null ? Number(dm.zone_id) : null,
      zone: dm.zone_id != null ? zoneMap.get(Number(dm.zone_id)) ?? null : null,
      completed_deliveries: completed,
      target_deliveries: target,
      remaining_deliveries: Math.max(0, target - completed),
      target_met: completed >= target,
      week_key: period.week_key,
    };
  });

  return {
    period: {
      week_key: period.week_key,
      week_starts_at: period.week_starts_at.toISOString(),
      week_ends_at: period.week_ends_at.toISOString(),
      target_deliveries: period.target_deliveries,
      closed_at: period.closed_at?.toISOString() ?? null,
    },
    data,
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function listAdminLockedCouriers(query: {
  search?: string;
  page: number;
  limit: number;
}) {
  const skip = (query.page - 1) * query.limit;
  const searchWhere = dmSearchWhere(query.search);
  let deliveryManIdFilter: bigint[] | undefined;
  if (searchWhere) {
    const matching = await prisma.delivery_men.findMany({
      where: searchWhere,
      select: { id: true },
      take: 500,
    });
    deliveryManIdFilter = matching.map((m) => m.id);
    if (deliveryManIdFilter.length === 0) {
      return { data: [], total: 0, page: query.page, limit: query.limit };
    }
  }

  const where: Prisma.dm_operational_restrictionsWhereInput = {
    restriction_type: WEEKLY_RESTRICTION_TYPE,
    active: true,
    ...(deliveryManIdFilter ? { delivery_man_id: { in: deliveryManIdFilter } } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.dm_operational_restrictions.findMany({
      where,
      orderBy: { locked_at: 'desc' },
      skip,
      take: query.limit,
    }),
    prisma.dm_operational_restrictions.count({ where }),
  ]);

  const dmIds = rows.map((r) => r.delivery_man_id);
  const periodIds = rows.map((r) => r.period_id).filter(Boolean) as bigint[];

  const [dms, periods, perfs] = await Promise.all([
    prisma.delivery_men.findMany({
      where: { id: { in: dmIds } },
      select: { id: true, f_name: true, l_name: true, phone: true, zone_id: true },
    }),
    periodIds.length
      ? prisma.dm_weekly_periods.findMany({ where: { id: { in: periodIds } } })
      : [],
    periodIds.length
      ? prisma.dm_weekly_performance.findMany({
          where: {
            period_id: { in: periodIds },
            delivery_man_id: { in: dmIds },
          },
        })
      : [],
  ]);

  const dmMap = new Map(dms.map((d) => [d.id.toString(), d]));
  const periodMap = new Map(periods.map((p) => [p.id.toString(), p]));
  const perfKey = (pid: bigint, dm: bigint) => `${pid}:${dm}`;
  const perfMap = new Map(perfs.map((p) => [perfKey(p.period_id, p.delivery_man_id), p]));

  const data = rows.map((r) => {
    const dm = dmMap.get(r.delivery_man_id.toString());
    const period = r.period_id != null ? periodMap.get(r.period_id.toString()) : null;
    const perf =
      r.period_id != null
        ? perfMap.get(perfKey(r.period_id, r.delivery_man_id))
        : undefined;
    return {
      restriction_id: Number(r.id),
      delivery_man_id: Number(r.delivery_man_id),
      name: dm ? [dm.f_name, dm.l_name].filter(Boolean).join(' ') : '—',
      phone: dm?.phone ?? null,
      failed_week_key: period?.week_key ?? null,
      completed_deliveries: perf?.delivery_count ?? 0,
      required_deliveries: period?.target_deliveries ?? perf?.target_deliveries ?? null,
      explanation_text: r.explanation_text,
      explanation_submitted_at: r.explanation_submitted_at?.toISOString() ?? null,
      locked_at: r.locked_at.toISOString(),
    };
  });

  return { data, total, page: query.page, limit: query.limit };
}

export async function listAdminWeeklyExemptions(query: { page: number; limit: number }) {
  const skip = (query.page - 1) * query.limit;
  const [rows, total] = await Promise.all([
    prisma.dm_weekly_exemptions.findMany({
      orderBy: { id: 'desc' },
      skip,
      take: query.limit,
    }),
    prisma.dm_weekly_exemptions.count(),
  ]);

  const dmIds = [...new Set(rows.map((r) => r.delivery_man_id))];
  const dms = await prisma.delivery_men.findMany({
    where: { id: { in: dmIds } },
    select: { id: true, f_name: true, l_name: true, phone: true },
  });
  const dmMap = new Map(dms.map((d) => [d.id.toString(), d]));

  return {
    data: rows.map((r) => {
      const dm = dmMap.get(r.delivery_man_id.toString());
      return {
        id: Number(r.id),
        delivery_man_id: Number(r.delivery_man_id),
        name: dm ? [dm.f_name, dm.l_name].filter(Boolean).join(' ') : '—',
        phone: dm?.phone ?? null,
        reason: r.reason,
        exempt_starts_at: r.exempt_starts_at.toISOString(),
        exempt_ends_at: r.exempt_ends_at.toISOString(),
        admin_notes: r.admin_notes,
        created_by_admin_id: Number(r.created_by_admin_id),
        created_at: r.created_at?.toISOString() ?? null,
      };
    }),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function createAdminWeeklyExemption(
  adminId: number,
  body: {
    delivery_man_id: number;
    reason: string;
    exempt_starts_at: Date;
    exempt_ends_at: Date;
    admin_notes?: string | null;
  }
) {
  const dm = await prisma.delivery_men.findUnique({
    where: { id: BigInt(body.delivery_man_id) },
    select: { id: true },
  });
  if (!dm) throw new Error('Delivery man not found');
  const now = new Date();
  const row = await prisma.dm_weekly_exemptions.create({
    data: {
      delivery_man_id: BigInt(body.delivery_man_id),
      reason: body.reason,
      exempt_starts_at: body.exempt_starts_at,
      exempt_ends_at: body.exempt_ends_at,
      admin_notes: body.admin_notes?.trim() || null,
      created_by_admin_id: BigInt(adminId),
      created_at: now,
      updated_at: now,
    },
  });
  return { id: Number(row.id) };
}

export async function deleteAdminWeeklyExemption(id: number) {
  await prisma.dm_weekly_exemptions.delete({ where: { id: BigInt(id) } });
}

export async function listAdminWeeklyPeriodHistory(query: { page: number; limit: number }) {
  const skip = (query.page - 1) * query.limit;
  const [rows, total] = await Promise.all([
    prisma.dm_weekly_periods.findMany({
      orderBy: { week_starts_at: 'desc' },
      skip,
      take: query.limit,
    }),
    prisma.dm_weekly_periods.count(),
  ]);
  return {
    data: rows.map((p) => ({
      id: Number(p.id),
      week_key: p.week_key,
      week_starts_at: p.week_starts_at.toISOString(),
      week_ends_at: p.week_ends_at.toISOString(),
      target_deliveries: p.target_deliveries,
      closed_at: p.closed_at?.toISOString() ?? null,
    })),
    total,
    page: query.page,
    limit: query.limit,
  };
}

export async function getAdminWeeklyOverview() {
  const period = await getCurrentWeeklyPeriod();
  const [tracked, met, locked] = await Promise.all([
    prisma.dm_weekly_performance.count({ where: { period_id: period.id } }),
    prisma.dm_weekly_performance.count({
      where: { period_id: period.id, target_met: true },
    }),
    prisma.dm_operational_restrictions.count({
      where: { restriction_type: WEEKLY_RESTRICTION_TYPE, active: true },
    }),
  ]);
  return {
    current_week_key: period.week_key,
    tracked_couriers: tracked,
    target_met_count: met,
    active_locked_couriers: locked,
  };
}