/**
 * Unit tests for sandbox POS partner onboarding helpers (no DB writes).
 */
import assert from 'assert';
import {
  assertSandboxOnboardingTarget,
  eventsMatchSubscription,
  parseEventsJson,
} from './lib/sandboxPosOnboarding/env';
import { resolvePartnerPreset } from './lib/sandboxPosOnboarding/presets';
import { buildOnboardingPlan } from './lib/sandboxPosOnboarding/service';
import { auditSandboxSideEffectEnv } from './lib/sandboxPosOnboarding/sideEffects';
import { POS_WEBHOOK_EVENTS } from './lib/sandboxPosOnboarding/types';

function withEnv(
  patch: Record<string, string | undefined>,
  fn: () => void
): void {
  const prev: Record<string, string | undefined> = {};
  for (const key of Object.keys(patch)) {
    prev[key] = process.env[key];
    const v = patch[key];
    if (v === undefined) delete process.env[key];
    else process.env[key] = v;
  }
  try {
    fn();
  } finally {
    for (const key of Object.keys(patch)) {
      if (prev[key] === undefined) delete process.env[key];
      else process.env[key] = prev[key];
    }
  }
}

function testHataboonPreset() {
  const p = resolvePartnerPreset('hataboon');
  assert.strictEqual(p.restaurantId, 11);
  assert.strictEqual(p.zoneId, 8);
  assert.strictEqual(p.externalMerchantId, 'HATABOON-SBX-11');
  assert.strictEqual(p.provider, 'generic');
  console.log('OK hataboon preset');
}

function testEventsMatch() {
  assert.strictEqual(
    eventsMatchSubscription(JSON.stringify([...POS_WEBHOOK_EVENTS]), POS_WEBHOOK_EVENTS),
    true
  );
  assert.strictEqual(
    eventsMatchSubscription(JSON.stringify(['order.created']), POS_WEBHOOK_EVENTS),
    false
  );
  assert.deepStrictEqual(parseEventsJson('order.created, order.updated'), [
    'order.created',
    'order.updated',
  ]);
  console.log('OK events parsing');
}

function testIdempotentPlanReusesCredentials() {
  const preset = resolvePartnerPreset('hataboon');
  const plan = buildOnboardingPlan({
    preset,
    apiBase: preset.apiBaseDefault,
    credentialRow: {
      id: BigInt(4),
      sandbox_key_prefix: 'gz_test_abc',
      sandbox_secret_hash: 'hash',
      sandbox_token_encrypted: 'v1:x',
      revoked_at: null,
    },
    webhookRow: {
      id: BigInt(9),
      url: preset.placeholderWebhookUrl,
      active: false,
      external_merchant_id: preset.externalMerchantId,
      events: JSON.stringify([...POS_WEBHOOK_EVENTS]),
      signing_secret: 'secret',
    },
    rotateToken: false,
    rotateSigningSecret: false,
  });
  assert.ok(plan.actions.some((a) => a.type === 'reuse_api_key'));
  assert.ok(plan.actions.some((a) => a.type === 'reuse_connection'));
  console.log('OK idempotent plan reuses existing rows');
}

function testEnvGuardsRejectProdApi() {
  withEnv(
    {
      POS_API_ENV: 'sandbox',
      SANDBOX_ONBOARDING_ACK_DEV_DATABASE: '1',
      DATABASE_URL: 'postgresql://postgres:x@127.0.0.1:5435/gizra_db',
    },
    () => {
      let threw = false;
      try {
        assertSandboxOnboardingTarget('https://backend-prod.gizra.app');
      } catch {
        threw = true;
      }
      assert.strictEqual(threw, true);
    }
  );
  console.log('OK rejects production API base');
}

function testEnvRequiresPosSandboxFlag() {
  withEnv(
    {
      POS_API_ENV: undefined,
      SANDBOX_ONBOARDING_ACK_DEV_DATABASE: '1',
      DATABASE_URL: 'postgresql://postgres:x@127.0.0.1:5435/gizra_db',
    },
    () => {
      let threw = false;
      try {
        assertSandboxOnboardingTarget('https://backend-dev.gizra.app');
      } catch (e) {
        threw = e instanceof Error && e.message.includes('POS_API_ENV');
      }
      assert.strictEqual(threw, true);
    }
  );
  console.log('OK requires POS_API_ENV=sandbox');
}

function testSideEffectAuditBlocksCustomerWhatsapp() {
  withEnv(
    {
      WHATSAPP_ENABLED: '1',
      WHATSAPP_ORDER_ENABLED: '1',
    },
    () => {
      const issues = auditSandboxSideEffectEnv();
      assert.ok(issues.some((i) => i.code === 'whatsapp_order' && i.severity === 'error'));
    }
  );
  console.log('OK side-effect audit flags customer WhatsApp');
}

function main(): void {
  testHataboonPreset();
  testEventsMatch();
  testIdempotentPlanReusesCredentials();
  testEnvGuardsRejectProdApi();
  testEnvRequiresPosSandboxFlag();
  testSideEffectAuditBlocksCustomerWhatsapp();
  console.log('All sandbox POS onboarding unit tests passed.');
}

main();