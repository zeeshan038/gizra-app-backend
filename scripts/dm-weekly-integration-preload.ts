/**
 * Loaded via `node -r ./scripts/dm-weekly-integration-preload.ts` before integration tests.
 * Must run before Prisma loads so DATABASE_URL points at dev-only Postgres.
 */
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const FORBIDDEN_PORTS = new Set(['5434']);

function parsePgUrl(raw: string): URL {
  return new URL(raw.replace(/^postgresql:/, 'http:'));
}

function assertDevIntegrationDatabaseUrl(raw: string, label: string): URL {
  let url: URL;
  try {
    url = parsePgUrl(raw);
  } catch {
    throw new Error(`${label} is not a valid PostgreSQL URL.`);
  }

  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
    throw new Error(`${label} must use loopback (127.0.0.1 or localhost).`);
  }

  const port = url.port || '5432';
  if (FORBIDDEN_PORTS.has(port)) {
    throw new Error(
      `${label} must not use port ${port} (Gizra prod tunnel / local gizra-postgres). Use docker-compose.dev Postgres on 127.0.0.1:5435.`
    );
  }

  const fromOverride = label === 'DM_WEEKLY_INTEGRATION_DATABASE_URL';
  if (!fromOverride && port !== '5435') {
    throw new Error(
      `DATABASE_URL for integration must be 127.0.0.1:5435 or set DM_WEEKLY_INTEGRATION_DATABASE_URL to a dev-only URL (port ≠ 5434).`
    );
  }
  if (fromOverride && (port === '5432' || port === '5433')) {
    throw new Error(
      `${label} must not use port ${port} (likely shared/local Postgres). Use gizra-dev-postgres (5435+).`
    );
  }

  const db = url.pathname.replace(/^\//, '').split('?')[0];
  if (db !== 'gizra_db') {
    throw new Error(`${label} database must be gizra_db.`);
  }

  if (!url.username) {
    throw new Error(`${label} must include a database username.`);
  }

  return url;
}

function main(): void {
  const override = process.env.DM_WEEKLY_INTEGRATION_DATABASE_URL?.trim();
  const source = override || process.env.DATABASE_URL?.trim();
  if (!source) {
    throw new Error(
      'Set DM_WEEKLY_INTEGRATION_DATABASE_URL to postgresql://postgres:PASSWORD@127.0.0.1:5435/gizra_db (dev docker only).'
    );
  }

  const label = override ? 'DM_WEEKLY_INTEGRATION_DATABASE_URL' : 'DATABASE_URL';
  assertDevIntegrationDatabaseUrl(source, label);

  if (override) {
    process.env.DATABASE_URL = override;
  } else if (parsePgUrl(source).port === '5434' || FORBIDDEN_PORTS.has(parsePgUrl(source).port || '5432')) {
    throw new Error(
      'DATABASE_URL points at forbidden port. Set DM_WEEKLY_INTEGRATION_DATABASE_URL for integration tests.'
    );
  }

  delete process.env.DM_WEEKLY_INTEGRATION_ALLOW_5434;
}

main();