#!/usr/bin/env node
/**
 * Idempotent sandbox third-party POS partner onboarding (Super Admin parity).
 *
 * Default: --dry-run (no writes). Use --apply to mutate development DB only.
 *
 * DATABASE_URL is resolved before Prisma loads so a 5435 override cannot be ignored.
 */
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

async function boot(): Promise<void> {
  const { applyOnboardingDatabaseUrl } = await import('./lib/sandboxPosOnboarding/env');
  try {
    applyOnboardingDatabaseUrl();
  } catch {
    // Full validation happens in main; missing URL is reported there.
  }
  const { runSandboxPosOnboarding } = await import('./lib/sandboxPosOnboarding/run');
  await runSandboxPosOnboarding(process.argv.slice(2));
}

boot().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
