import { resolvePosApiEnv } from '../../../src/utils/pos/auth/token';

const FORBIDDEN_DB = [
  /backend-prod\.gizra\.app/i,
  /gizra_prod/i,
  /prod\.gizra/i,
  /gizra-postgres(?!-dev)/i,
  /:5434(\/|$|\?)/,
];
const FORBIDDEN_API = [/backend-prod\.gizra\.app/i];
const ALLOWED_LOOPBACK_PORTS = new Set(['5435']);

export type SandboxOnboardingTarget = {
  apiBase: string;
  databaseUrl: string;
  posApiEnv: 'sandbox';
  databaseHost: string;
};

function parseDbUrl(raw: string): URL {
  return new URL(raw.replace(/^postgresql:/, 'http:'));
}

export function resolveOnboardingDatabaseUrl(): string {
  const url = (
    process.env.SANDBOX_ONBOARDING_DATABASE_URL?.trim() ||
    process.env.DATABASE_URL?.trim() ||
    ''
  ).replace(/\?.*$/, '');
  if (!url) {
    throw new Error(
      'DATABASE_URL or SANDBOX_ONBOARDING_DATABASE_URL is required for sandbox POS onboarding.'
    );
  }
  return url;
}

export function applyOnboardingDatabaseUrl(): string {
  const url = resolveOnboardingDatabaseUrl();
  process.env.DATABASE_URL = url;
  return url;
}

export function assertSandboxOnboardingTarget(apiBaseInput: string): SandboxOnboardingTarget {
  const apiBase = apiBaseInput.replace(/\/$/, '');
  if (!apiBase) {
    throw new Error('--api-base is required (e.g. https://backend-dev.gizra.app)');
  }

  if (FORBIDDEN_API.some((r) => r.test(apiBase))) {
    throw new Error(`Refusing to run: API base looks like production (${apiBase})`);
  }

  let apiHost: string;
  try {
    apiHost = new URL(apiBase).hostname.toLowerCase();
  } catch {
    throw new Error(`Invalid --api-base URL: ${apiBase}`);
  }

  if (apiHost !== 'backend-dev.gizra.app' && apiHost !== 'localhost' && apiHost !== '127.0.0.1') {
    throw new Error(
      `API base host must be backend-dev.gizra.app (got ${apiHost}). Use dev sandbox only.`
    );
  }

  if (process.env.POS_API_ENV?.trim().toLowerCase() !== 'sandbox') {
    throw new Error(
      'POS_API_ENV must be explicitly set to "sandbox" (never rely on NODE_ENV alone).'
    );
  }

  const resolved = resolvePosApiEnv();
  if (resolved !== 'sandbox') {
    throw new Error(
      `resolvePosApiEnv() returned "${resolved}"; host must be sandbox-only for this script.`
    );
  }

  if (FORBIDDEN_API.some((r) => r.test(process.env.API_PUBLIC_URL ?? ''))) {
    throw new Error('API_PUBLIC_URL must not point at production.');
  }

  const databaseUrl = resolveOnboardingDatabaseUrl();
  if (FORBIDDEN_DB.some((r) => r.test(databaseUrl))) {
    throw new Error(
      'Refusing to run: database URL looks like production or the prod tunnel port 5434.'
    );
  }

  const db = parseDbUrl(databaseUrl);
  const databaseHost = db.host;
  const hostname = db.hostname.toLowerCase();
  const port = db.port || '5432';

  if (hostname === '167.233.245.44' && port !== '5435') {
    throw new Error('Refusing to run: VPS database port must be 5435 (gizra-dev-postgres).');
  }

  if ((hostname === '127.0.0.1' || hostname === 'localhost') && !ALLOWED_LOOPBACK_PORTS.has(port)) {
    throw new Error(
      `Refusing to run: loopback database port must be 5435 (gizra-dev-postgres tunnel). Got ${port}. Port 5434 is production/local shared Postgres.`
    );
  }

  if (process.env.SANDBOX_ONBOARDING_ACK_DEV_DATABASE !== '1') {
    throw new Error(
      'Set SANDBOX_ONBOARDING_ACK_DEV_DATABASE=1 after confirming DATABASE_URL targets development (not production).'
    );
  }

  if (db.pathname.replace(/^\//, '').split('?')[0] !== 'gizra_db') {
    throw new Error('Onboarding database name must be gizra_db.');
  }

  return {
    apiBase,
    databaseUrl,
    posApiEnv: 'sandbox',
    databaseHost,
  };
}

export function parseEventsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch {
    /* csv */
  }
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function eventsMatchSubscription(
  stored: string | null | undefined,
  expected: readonly string[]
): boolean {
  const have = new Set(parseEventsJson(stored));
  return expected.every((e) => have.has(e)) && have.size === expected.length;
}
