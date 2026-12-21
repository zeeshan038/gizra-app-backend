#!/usr/bin/env node
/**
 * Idempotent sandbox third-party POS partner onboarding (Super Admin parity).
 *
 * Default: --dry-run (no writes). Use --apply to mutate development DB only.
 */
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

import prisma from '../src/config/database';
import {
  assertSandboxOnboardingTarget,
  resolveOnboardingDatabaseUrl,
} from './lib/sandboxPosOnboarding/env';
import { resolvePartnerPreset } from './lib/sandboxPosOnboarding/presets';
import {
  assertRemoteRestaurantMatches,
  fetchRemoteRestaurant,
} from './lib/sandboxPosOnboarding/remoteVerify';
import {
  applySandboxPosOnboarding,
  assertDatabaseRestaurantMatches,
  buildOnboardingPlan,
  fetchOnboardingState,
  loadRestaurantRow,
  summarizePlanActions,
  connectionEventsForDisplay,
} from './lib/sandboxPosOnboarding/service';
import {
  auditDatabasePaymentFlags,
  auditOnboardingSideEffects,
  formatSideEffectReport,
} from './lib/sandboxPosOnboarding/sideEffects';
import {
  credentialsFilePath,
  redactBundleForLog,
  writeCredentialBundle,
} from './lib/sandboxPosOnboarding/credentials';
import {
  verifyPosTokenHttpIsolation,
  verifyRestaurantApiIsolation,
} from './lib/sandboxPosOnboarding/isolation';
import { POS_WEBHOOK_EVENTS } from './lib/sandboxPosOnboarding/types';

type CliOptions = {
  partner: string;
  apply: boolean;
  rotateToken: boolean;
  rotateSigningSecret: boolean;
  apiBase: string;
};

function parseArgs(argv: string[]): CliOptions {
  let partner = 'hataboon';
  let apply = false;
  let rotateToken = false;
  let rotateSigningSecret = false;
  let apiBase = '';

  for (const arg of argv) {
    if (arg === '--apply') apply = true;
    else if (arg === '--dry-run') apply = false;
    else if (arg === '--rotate-token') rotateToken = true;
    else if (arg === '--rotate-signing-secret') rotateSigningSecret = true;
    else if (arg.startsWith('--partner=')) partner = arg.slice('--partner='.length);
    else if (arg.startsWith('--api-base=')) apiBase = arg.slice('--api-base='.length);
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: onboardSandboxPosPartner.ts [--dry-run|--apply] [options]

Options:
  --partner=hataboon     Preset (restaurant, merchant id, provider)
  --api-base=URL         Default: preset api base (backend-dev)
  --rotate-token         Regenerate gz_test_ token even if one exists
  --rotate-signing-secret Regenerate webhook signing secret
  --apply                Write to development database (default: dry-run)

Required env:
  POS_API_ENV=sandbox
  SANDBOX_ONBOARDING_ACK_DEV_DATABASE=1
  DATABASE_URL or SANDBOX_ONBOARDING_DATABASE_URL → development gizra_db
`);
      process.exit(0);
    }
  }

  return { partner, apply, rotateToken, rotateSigningSecret, apiBase };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const preset = resolvePartnerPreset(opts.partner);
  const apiBase = (opts.apiBase || preset.apiBaseDefault).replace(/\/$/, '');

  const target = assertSandboxOnboardingTarget(apiBase);
  process.env.DATABASE_URL = resolveOnboardingDatabaseUrl();

  console.log(`Sandbox POS onboarding — ${opts.apply ? 'APPLY' : 'DRY-RUN'}`);
  console.log(`Partner: ${preset.slug}`);
  console.log(`API base: ${target.apiBase}`);
  console.log(`Database host: ${target.databaseHost}`);

  const remote = await fetchRemoteRestaurant(target.apiBase, preset.restaurantId);
  assertRemoteRestaurantMatches(remote, preset.expectedName);
  console.log(`Remote dev API: restaurant #${remote.id} OK ("${remote.name}")`);

  const dbRow = await loadRestaurantRow(prisma, preset.restaurantId);
  if (!dbRow) {
    throw new Error(
      `Restaurant ${preset.restaurantId} not found in development database (${target.databaseHost}).`
    );
  }
  assertDatabaseRestaurantMatches(dbRow, preset);
  console.log(
    `Dev database: restaurant #${Number(dbRow.id)} zone_id=${dbRow.zone_id} OK`
  );

  const sideIssues = [
    ...auditOnboardingSideEffects(target.apiBase),
    ...(await auditDatabasePaymentFlags(prisma)),
  ];
  const blocking = sideIssues.filter((i) => i.severity === 'error');
  console.log(formatSideEffectReport(sideIssues));
  if (blocking.length) {
    throw new Error(
      'Side-effect audit has blocking errors. Fix backend-dev environment before onboarding.'
    );
  }

  const { credentialRow, webhookRow } = await fetchOnboardingState(prisma, preset.restaurantId);
  const plan = buildOnboardingPlan({
    preset,
    apiBase: target.apiBase,
    credentialRow,
    webhookRow,
    rotateToken: opts.rotateToken,
    rotateSigningSecret: opts.rotateSigningSecret,
  });

  console.log('\nPlanned actions:');
  for (const line of summarizePlanActions(plan)) {
    console.log(`  - ${line}`);
  }
  if (plan.warnings.length) {
    console.log('\nWarnings:');
    for (const w of plan.warnings) console.log(`  ! ${w}`);
  }

  if (webhookRow) {
    console.log('\nCurrent webhook connection:');
    console.log(`  id: ${webhookRow.id.toString()}`);
    console.log(`  active: ${webhookRow.active}`);
    console.log(`  merchant: ${webhookRow.external_merchant_id ?? 'null'}`);
    console.log(`  events: ${connectionEventsForDisplay(webhookRow.events).join(', ')}`);
  }
  if (credentialRow?.sandbox_key_prefix) {
    console.log(`\nCurrent sandbox key prefix: ${credentialRow.sandbox_key_prefix}`);
  }

  if (!opts.apply) {
    console.log('\nDry-run complete — no database changes. Re-run with --apply to execute.');
    return;
  }

  const result = await applySandboxPosOnboarding(prisma, preset, {
    rotateToken: opts.rotateToken,
    rotateSigningSecret: opts.rotateSigningSecret,
  });

  const isolationDb = await verifyRestaurantApiIsolation(
    prisma,
    result.keyRecord,
    preset.restaurantId
  );
  console.log(`\nIsolation (DB): ${isolationDb.detail}`);
  if (!isolationDb.ok) {
    throw new Error(isolationDb.detail);
  }

  if (isolationDb.otherOrderId) {
    const isolationHttp = await verifyPosTokenHttpIsolation({
      apiBase: target.apiBase,
      token: result.apiToken,
      foreignOrderId: isolationDb.otherOrderId,
    });
    console.log(`Isolation (HTTP): ${isolationHttp.detail}`);
    if (!isolationHttp.ok) {
      throw new Error(isolationHttp.detail);
    }
  }

  const credPath = credentialsFilePath(preset.slug, preset.restaurantId);
  const bundle = {
    partner: preset.slug,
    api_base: target.apiBase,
    environment: 'sandbox' as const,
    restaurant_id: preset.restaurantId,
    zone_id: preset.zoneId,
    restaurant_name: preset.expectedName,
    provider: preset.provider,
    external_merchant_id: preset.externalMerchantId,
    api_token: result.apiToken,
    webhook_signing_secret: result.signingSecret,
    webhook_url: preset.placeholderWebhookUrl,
    webhook_active: false,
    webhook_events: [...POS_WEBHOOK_EVENTS],
    partner_api_key_row_id: result.apiKeyRowId.toString(),
    partner_webhook_row_id: result.webhookRowId.toString(),
    generated_at: new Date().toISOString(),
    rotate_token: result.tokenCreated,
    rotate_signing_secret: result.signingSecretCreated,
  };
  writeCredentialBundle(credPath, bundle);

  console.log('\nApply complete.');
  console.log(`Credentials written: ${credPath}`);
  console.log('Summary (secrets redacted):');
  console.log(JSON.stringify(redactBundleForLog(bundle), null, 2));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });