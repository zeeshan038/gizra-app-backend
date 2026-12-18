/**
 * READ-ONLY safety audit after Phase 1 integration tests.
 * No INSERT/UPDATE/DELETE. No migrations.
 */
import dotenv from 'dotenv';
import path from 'path';
import { Prisma } from '@prisma/client';
import prisma from '../src/config/database';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

function connSummary() {
  const u = new URL((process.env.DATABASE_URL ?? '').replace(/^postgresql:/, 'http:'));
  return {
    host: u.hostname,
    port: u.port || '5432',
    database: u.pathname.replace(/^\//, '').split('?')[0],
  };
}

async function main() {
  const summary: Record<string, unknown> = {
    audited_at: new Date().toISOString(),
    env_connection: connSummary(),
  };

  const [ident] = await prisma.$queryRaw<
    Array<{ db: string; server_addr: string | null; server_port: number | null }>
  >`
    SELECT current_database() AS db,
           inet_server_addr()::text AS server_addr,
           inet_server_port()::int AS server_port
  `;
  summary.postgres_session = ident;

  summary.weekly_business_settings = await prisma.business_settings.findMany({
    where: { key: { startsWith: 'dm_weekly' } },
    select: { key: true, value: true, updated_at: true },
  });

  summary.test_delivery_men = await prisma.delivery_men.findMany({
    where: {
      OR: [
        { f_name: 'E2E', l_name: { startsWith: 'Weekly ' } },
        { phone: { startsWith: '+97259' } },
      ],
    },
    select: {
      id: true,
      f_name: true,
      l_name: true,
      phone: true,
      status: true,
      active: true,
      created_at: true,
    },
    orderBy: { id: 'asc' },
    take: 100,
  });

  const testDmIds = (summary.test_delivery_men as Array<{ id: bigint }>).map((d) => d.id);

  summary.e2e_weekly_periods = await prisma.dm_weekly_periods.findMany({
    where: { week_key: { startsWith: 'e2e-' } },
    select: {
      id: true,
      week_key: true,
      closed_at: true,
      target_deliveries: true,
    },
    orderBy: { id: 'asc' },
  });

  const testOrderMin = 100860n;
  summary.orders_id_range_gte_100860 = await prisma.orders.findMany({
    where: { id: { gte: testOrderMin } },
    select: {
      id: true,
      order_status: true,
      delivery_man_id: true,
      delivered: true,
      created_at: true,
    },
    orderBy: { id: 'asc' },
    take: 200,
  });

  if (testDmIds.length > 0) {
    summary.restrictions_on_test_dms = await prisma.dm_operational_restrictions.findMany({
      where: { delivery_man_id: { in: testDmIds } },
      select: {
        id: true,
        delivery_man_id: true,
        active: true,
        restriction_type: true,
        locked_at: true,
        unlocked_at: true,
      },
    });
  }

  summary.active_weekly_restrictions_all = await prisma.dm_operational_restrictions.findMany({
    where: { restriction_type: 'weekly_delivery_target', active: true },
    select: {
      id: true,
      delivery_man_id: true,
      locked_at: true,
      period_id: true,
    },
    take: 50,
  });

  const activeLockDmIds = (
    summary.active_weekly_restrictions_all as Array<{ delivery_man_id: bigint }>
  ).map((r) => r.delivery_man_id);

  if (activeLockDmIds.length > 0) {
    summary.real_couriers_with_active_weekly_lock = await prisma.delivery_men.findMany({
      where: {
        id: { in: activeLockDmIds },
        NOT: {
          OR: [
            { f_name: 'E2E', l_name: { startsWith: 'Weekly ' } },
            { phone: { startsWith: '+97259' } },
          ],
        },
      },
      select: { id: true, f_name: true, l_name: true, phone: true },
    });
  } else {
    summary.real_couriers_with_active_weekly_lock = [];
  }

  const creditRows = await prisma.dm_weekly_delivery_credits.findMany({
    select: { order_id: true, delivery_man_id: true, period_id: true },
    orderBy: { id: 'desc' },
    take: 50,
  });
  summary.recent_weekly_credits = creditRows;

  if (creditRows.length > 0) {
    const orderIds = creditRows.map((c) => c.order_id);
    summary.order_transactions_for_credited_orders = await prisma.order_transactions.findMany({
      where: { order_id: { in: orderIds.map((id) => new Prisma.Decimal(id.toString())) } },
      select: { id: true, order_id: true, delivery_man_id: true, created_at: true },
    });
  }

  summary.performance_rows_recent = await prisma.dm_weekly_performance.findMany({
    orderBy: { id: 'desc' },
    take: 30,
    select: {
      id: true,
      delivery_man_id: true,
      period_id: true,
      delivery_count: true,
      target_met: true,
    },
  });

  summary.exemptions_recent = await prisma.dm_weekly_exemptions.findMany({
    orderBy: { id: 'desc' },
    take: 20,
    select: {
      id: true,
      delivery_man_id: true,
      reason: true,
      exempt_starts_at: true,
    },
  });

  const [orderStats] = await prisma.$queryRaw<
    Array<{ orders_row_count: number; max_order_id: string | null }>
  >`
    SELECT (SELECT count(*)::int FROM orders) AS orders_row_count,
           (SELECT max(id)::text FROM orders) AS max_order_id
  `;
  summary.orders_fingerprint = orderStats;

  const weeklyMig = await prisma.$queryRaw<
    Array<{ migration_name: string; finished_at: Date | null }>
  >`
    SELECT migration_name, finished_at
    FROM _prisma_migrations
    WHERE migration_name LIKE '%dm_weekly%'
    ORDER BY finished_at DESC NULLS LAST
    LIMIT 3
  `;
  summary.dm_weekly_migrations = weeklyMig;

  summary.orphan_order_transactions_gte_100860 = await prisma.$queryRaw<
    Array<{ id: string; order_id: string; delivery_man_id: string | null }>
  >`
    SELECT t.id::text, t.order_id::text, t.delivery_man_id::text
    FROM order_transactions t
    LEFT JOIN orders o ON o.id = t.order_id::bigint
    WHERE o.id IS NULL AND t.order_id >= 100860
    ORDER BY t.order_id
  `;

  summary.connection_note =
    summary.env_connection &&
    (summary.env_connection as { port: string }).port === '5434'
      ? 'Port 5434 is Gizra prod tunnel OR local Docker gizra-postgres (see scripts/migrate-on-mac.sh). Whichever binds localhost:5434 wins — verify with orders_fingerprint before destructive work.'
      : null;

  console.log(JSON.stringify(summary, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());