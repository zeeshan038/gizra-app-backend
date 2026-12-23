import prisma from '../../../src/config/database';
import {
  assertSandboxOnboardingTarget,
  applyOnboardingDatabaseUrl,
} from './env';
import { resolvePartnerPreset } from './presets';
import {
  assertRemoteRestaurantMatches,
  fetchRemoteRestaurant,
} from './remoteVerify';
import { assertConnectedDatabaseIsBackendDev } from './dbIdentity';
import {
  applySandboxPosOnboarding,
  assertDatabaseRestaurantMatches,
  buildOnboardingPlan,
  fetchOnboardingState,
  loadRestaurantRow,
  summarizePlanActions,
  connectionEventsForDisplay,
} from './service';
import {
  auditDatabasePaymentFlags,
  formatSideEffectReport,
} from './sideEffects';
import {
  auditBackendDevPublicConfig,
  auditBackendDevServerEnvViaSsh,
} from './remoteDevAudit';
import {
  credentialsFilePath,
  redactBundleForLog,
  writeCredentialBundle,
} from './credentials';
import {
  verifyPosTokenHttpIsolation,
  verifyRestaurantApiIsolation,
  verifyRestaurantScopeBeforeCredentials,
} from './isolation';
import { POS_WEBHOOK_EVENTS } from './types';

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
  SANDBOX_ONBOARDING_DATABASE_URL → 127.0.0.1:5435/gizra_db (gizra-dev-postgres)
`);
      process.exit(0);
    }
  }

  return { partner, apply, rotateToken, rotateSigningSecret, apiBase };
}

export async function runSandboxPosOnboarding(argv: string[]): Promise<void> {
  const opts = parseArgs(argv);
  const preset = resolvePartnerPreset(opts.partner);
  const apiBase = (opts.apiBase || preset.apiBaseDefault).replace(/\/$/, '');

  applyOnboardingDatabaseUrl();
  const target = assertSandboxOnboardingTarget(apiBase);

  console.log(`Sandbox POS onboarding — ${opts.apply ? 'APPLY' : 'DRY-RUN'}`);
  console.log(`Partner: ${preset.slug}`);
  console.log(`API base: ${target.apiBase}`);
  console.log(`Database host: ${target.databaseHost}`);
  console.log(`Merchant ID: ${preset.externalMerchantId}`);

  try {
    const remote = await fetchRemoteRestaurant(target.apiBase, preset.restaurantId);
    assertRemoteRestaurantMatches(remote, preset.expectedName);
    console.log(`Remote dev API: restaurant #${remote.id} OK ("${remote.name}")`);

    const identity = await assertConnectedDatabaseIsBackendDev({
      prisma,
      apiBase: target.apiBase,
      restaurantId: preset.restaurantId,
      restaurantLat: remote.latitude,
      restaurantLng: remote.longitude,
    });
    console.log(
      `DB identity: matches backend-dev (zone ${identity.db.zoneId} ${identity.db.zoneName}, app ${identity.db.appMinimumVersionAndroid}); production fingerprint rejected`
    );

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

    const isolationBefore = await verifyRestaurantScopeBeforeCredentials(
      prisma,
      preset.restaurantId
    );
    console.log(`Isolation (pre-credential DB scope): ${isolationBefore.detail}`);
    if (!isolationBefore.ok) {
      throw new Error(isolationBefore.detail);
    }

    const sshAudit = await auditBackendDevServerEnvViaSsh({
      restaurantId: preset.restaurantId,
    });
    console.log(sshAudit.detail);

    const sideIssues = [
      ...(await auditBackendDevPublicConfig({
        apiBase: target.apiBase,
        restaurantId: preset.restaurantId,
        restaurantLat: remote.latitude,
        restaurantLng: remote.longitude,
      })),
      ...sshAudit.issues,
      ...(await auditDatabasePaymentFlags(prisma)),
    ];
    const blocking = sideIssues.filter((i) => i.severity === 'error');
    console.log(formatSideEffectReport(sideIssues));
    if (blocking.length) {
      throw new Error(
        'Side-effect audit has blocking errors. Confirm backend-dev isolation before onboarding.'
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
    } else {
      console.log('\nCurrent webhook connection: none');
    }
    if (credentialRow?.sandbox_key_prefix) {
      console.log(`\nCurrent sandbox key prefix: ${credentialRow.sandbox_key_prefix}`);
    } else {
      console.log('\nCurrent sandbox API key: none');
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
  } finally {
    await prisma.$disconnect();
  }
}
