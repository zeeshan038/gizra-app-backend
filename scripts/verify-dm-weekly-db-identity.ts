/**
 * Read-only DB identity + weekly migration check. Never prints passwords.
 * Run: npx ts-node scripts/verify-dm-weekly-db-identity.ts
 * Optional: DATABASE_URL=... npx ts-node ...  (compare 5434 vs 5435)
 */
import dotenv from 'dotenv';
import path from 'path';
import prisma from '../src/config/database';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const portArg = process.argv.find((a) => a.startsWith('--port='));
if (portArg && process.env.DATABASE_URL) {
  const forcedPort = portArg.split('=')[1];
  const u = new URL(process.env.DATABASE_URL.replace(/^postgresql:/, 'http:'));
  u.port = forcedPort;
  u.hostname = '127.0.0.1';
  const db = u.pathname.replace(/^\//, '').split('?')[0];
  process.env.DATABASE_URL = `postgresql://${encodeURIComponent(decodeURIComponent(u.username))}:${encodeURIComponent(decodeURIComponent(u.password))}@127.0.0.1:${forcedPort}/${db}?schema=public`;
}

function sanitizedUrl(): { host: string; port: string; database: string; user: string } {
  const raw = process.env.DATABASE_URL ?? '';
  const u = new URL(raw.replace(/^postgresql:/, 'http:'));
  return {
    host: u.hostname,
    port: u.port || '5432',
    database: u.pathname.replace(/^\//, '').split('?')[0],
    user: decodeURIComponent(u.username),
  };
}

async function inspect(label: string) {
  const conn = sanitizedUrl();
  const [ident] = await prisma.$queryRaw<
    Array<{
      db: string;
      server_addr: string | null;
      server_port: number | null;
    }>
  >`
    SELECT current_database() AS db,
           inet_server_addr()::text AS server_addr,
           inet_server_port()::int AS server_port
  `;

  const mig = await prisma.$queryRaw<
    Array<{ migration_name: string; finished_at: Date | null }>
  >`
    SELECT migration_name, finished_at
    FROM _prisma_migrations
    WHERE migration_name LIKE '%dm_weekly%'
    ORDER BY finished_at DESC
    LIMIT 5
  `;

  const [tbl] = await prisma.$queryRaw<Array<{ periods_table: string | null }>>`
    SELECT to_regclass('public.dm_weekly_periods')::text AS periods_table
  `;

  const settings = await prisma.business_settings.findMany({
    where: { key: { startsWith: 'dm_weekly' } },
    select: { key: true, value: true },
  });

  const orderCount = await prisma.orders.count();

  console.log(
    JSON.stringify(
      {
        label,
        env_connection: conn,
        postgres_session: ident,
        weekly_migration_rows: mig,
        dm_weekly_periods_table: tbl?.periods_table ?? null,
        dm_weekly_business_settings: settings.map((s) => ({
          key: s.key,
          enabled: s.value === '1',
        })),
        orders_row_count: orderCount,
      },
      null,
      2
    )
  );
}

async function main() {
  const label = process.env.VERIFY_DB_LABEL ?? 'default_.env';
  await inspect(label);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());