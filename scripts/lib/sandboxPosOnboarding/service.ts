import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import { generatePosApiToken } from '../../../src/utils/pos/auth/token';
import type { PosApiKeyRecord } from '../../../src/utils/pos/auth/token';
import { decryptPosToken, encryptPosToken } from '../../../src/utils/pos/auth/tokenVault';
import { eventsMatchSubscription, parseEventsJson } from './env';
import type { SandboxPosPartnerPreset } from './types';
import { POS_WEBHOOK_EVENTS, type OnboardingPlan, type OnboardingPlanAction } from './types';

const SCOPES = ['orders:read', 'orders:write'];

export type DatabaseRestaurantRow = {
  id: bigint;
  name: string;
  zone_id: number | null;
  email: string | null;
  phone: string | null;
};

export async function loadRestaurantRow(
  prisma: PrismaClient,
  restaurantId: number
): Promise<DatabaseRestaurantRow | null> {
  const row = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { id: true, name: true, zone_id: true, email: true, phone: true },
  });
  if (!row) return null;
  return {
    ...row,
    zone_id: row.zone_id != null ? Number(row.zone_id) : null,
  };
}

export function assertDatabaseRestaurantMatches(
  row: DatabaseRestaurantRow,
  preset: SandboxPosPartnerPreset
): void {
  if (Number(row.id) !== preset.restaurantId) {
    throw new Error(`Restaurant id mismatch: ${row.id}`);
  }
  if (row.zone_id !== preset.zoneId) {
    throw new Error(
      `Restaurant zone_id mismatch: expected ${preset.zoneId}, got ${row.zone_id ?? 'null'}`
    );
  }
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  if (norm(row.name) !== norm(preset.expectedName)) {
    throw new Error(
      `Restaurant name mismatch in dev database: expected "${preset.expectedName}", got "${row.name}"`
    );
  }
}

export function buildOnboardingPlan(input: {
  preset: SandboxPosPartnerPreset;
  apiBase: string;
  credentialRow: {
    id: bigint;
    sandbox_key_prefix: string | null;
    sandbox_secret_hash: string | null;
    sandbox_token_encrypted: string | null;
    revoked_at: Date | null;
  } | null;
  webhookRow: {
    id: bigint;
    url: string;
    active: boolean;
    external_merchant_id: string | null;
    events: string;
    signing_secret: string;
  } | null;
  rotateToken: boolean;
  rotateSigningSecret: boolean;
}): OnboardingPlan {
  const actions: OnboardingPlanAction[] = [];
  const warnings: string[] = [];

  const cred = input.credentialRow;
  const hook = input.webhookRow;

  const hasSandboxToken =
    cred &&
    !cred.revoked_at &&
    Boolean(cred.sandbox_secret_hash || cred.sandbox_token_encrypted);

  if (!hasSandboxToken) {
    actions.push({ type: 'create_api_key' });
  } else if (input.rotateToken) {
    actions.push({ type: 'create_api_key' });
  } else {
    actions.push({
      type: 'reuse_api_key',
      keyId: cred!.id.toString(),
      keyPrefix: cred!.sandbox_key_prefix,
    });
  }

  if (!hook) {
    actions.push({ type: 'create_connection' });
  } else {
    const changes: string[] = [];
    if (hook.external_merchant_id !== input.preset.externalMerchantId) {
      changes.push(
        `external_merchant_id ${hook.external_merchant_id ?? 'null'} → ${input.preset.externalMerchantId}`
      );
    }
    if (hook.url !== input.preset.placeholderWebhookUrl) {
      changes.push('url → placeholder (until partner HTTPS endpoint)');
    }
    if (hook.active) {
      changes.push('active true → false');
    }
    if (!eventsMatchSubscription(hook.events, POS_WEBHOOK_EVENTS)) {
      changes.push(`events → ${POS_WEBHOOK_EVENTS.join(',')}`);
    }
    if (input.rotateSigningSecret) {
      changes.push('signing_secret → rotate');
    }
    if (changes.length) {
      actions.push({
        type: 'update_connection',
        connectionId: hook.id.toString(),
        changes,
      });
    } else {
      actions.push({ type: 'reuse_connection', connectionId: hook.id.toString() });
    }

    if (
      hook.external_merchant_id &&
      hook.external_merchant_id !== input.preset.externalMerchantId
    ) {
      warnings.push(
        `Existing webhook uses merchant id "${hook.external_merchant_id}"; will align to ${input.preset.externalMerchantId}.`
      );
    }
  }

  return {
    partner: input.preset.slug,
    restaurantId: input.preset.restaurantId,
    apiBase: input.apiBase,
    actions,
    warnings,
  };
}

export type ApplyOnboardingResult = {
  apiKeyRowId: bigint;
  webhookRowId: bigint;
  apiToken: string;
  signingSecret: string;
  tokenCreated: boolean;
  signingSecretCreated: boolean;
  keyRecord: PosApiKeyRecord;
};

export async function applySandboxPosOnboarding(
  prisma: PrismaClient,
  preset: SandboxPosPartnerPreset,
  options: { rotateToken: boolean; rotateSigningSecret: boolean }
): Promise<ApplyOnboardingResult> {
  const now = new Date();
  const restaurantId = preset.restaurantId;

  const existingKey = await prisma.partner_api_keys.findFirst({
    where: { restaurant_id: new Prisma.Decimal(restaurantId) },
    orderBy: { id: 'desc' },
  });

  let webhookRow = await prisma.partner_webhooks.findFirst({
    where: { restaurant_id: new Prisma.Decimal(restaurantId) },
    orderBy: { id: 'desc' },
  });

  const plan = buildOnboardingPlan({
    preset,
    apiBase: preset.apiBaseDefault,
    credentialRow: existingKey,
    webhookRow,
    rotateToken: options.rotateToken,
    rotateSigningSecret: options.rotateSigningSecret,
  });

  let apiToken = '';
  let tokenCreated = false;
  let keyRow = existingKey;

  const willCreateToken = plan.actions.some((a) => a.type === 'create_api_key');

  if (!willCreateToken && existingKey?.sandbox_secret_hash && !options.rotateToken) {
    apiToken = decryptPosToken(existingKey.sandbox_token_encrypted) ?? '';
    if (!apiToken) {
      throw new Error(
        'Sandbox token exists but cannot be decrypted from vault. Re-run with --rotate-token or fix POS_TOKEN_SECRET/JWT_SECRET on this host.'
      );
    }
  }

  if (willCreateToken || !existingKey?.sandbox_secret_hash) {
    const generated = generatePosApiToken('sandbox');
    apiToken = generated.token;
    tokenCreated = willCreateToken || !existingKey?.sandbox_secret_hash;
    const encrypted = encryptPosToken(generated.token);
    const envData = {
      sandbox_key_id: generated.keyId,
      sandbox_secret_hash: generated.secretHash,
      sandbox_key_prefix: generated.keyPrefix,
      sandbox_token_encrypted: encrypted,
    };

    if (existingKey) {
      keyRow = await prisma.partner_api_keys.update({
        where: { id: existingKey.id },
        data: {
          name: preset.credentialName,
          provider: preset.provider,
          scopes: JSON.stringify(SCOPES),
          environment: 'both',
          revoked_at: null,
          key_id: generated.keyId,
          secret_hash: generated.secretHash,
          key_prefix: generated.keyPrefix,
          token_encrypted: encrypted,
          ...envData,
          updated_at: now,
        },
      });
    } else {
      keyRow = await prisma.partner_api_keys.create({
        data: {
          restaurant_id: new Prisma.Decimal(restaurantId),
          name: preset.credentialName,
          provider: preset.provider,
          scopes: JSON.stringify(SCOPES),
          environment: 'both',
          key_id: generated.keyId,
          secret_hash: generated.secretHash,
          key_prefix: generated.keyPrefix,
          token_encrypted: encrypted,
          ...envData,
          created_at: now,
          updated_at: now,
        },
      });
    }
  }

  if (!keyRow) {
    throw new Error('Failed to resolve partner_api_keys row after apply');
  }

  let signingSecret = webhookRow?.signing_secret ?? '';
  let signingSecretCreated = false;

  const willCreateConnection = plan.actions.some((a) => a.type === 'create_connection');
  const willUpdateConnection = plan.actions.some((a) => a.type === 'update_connection');

  if (willCreateConnection) {
    signingSecret = crypto.randomBytes(32).toString('base64url');
    signingSecretCreated = true;
    webhookRow = await prisma.partner_webhooks.create({
      data: {
        restaurant_id: new Prisma.Decimal(restaurantId),
        url: preset.placeholderWebhookUrl,
        events: JSON.stringify([...POS_WEBHOOK_EVENTS]),
        signing_secret: signingSecret,
        active: false,
        provider: preset.provider,
        external_merchant_id: preset.externalMerchantId,
        created_at: now,
        updated_at: now,
      },
    });
  } else if (webhookRow && (willUpdateConnection || options.rotateSigningSecret)) {
    if (options.rotateSigningSecret) {
      signingSecret = crypto.randomBytes(32).toString('base64url');
      signingSecretCreated = true;
    }
    const data: Record<string, unknown> = {
      url: preset.placeholderWebhookUrl,
      events: JSON.stringify([...POS_WEBHOOK_EVENTS]),
      active: false,
      provider: preset.provider,
      external_merchant_id: preset.externalMerchantId,
      updated_at: now,
    };
    if (signingSecretCreated) {
      data.signing_secret = signingSecret;
    }
    webhookRow = await prisma.partner_webhooks.update({
      where: { id: webhookRow.id },
      data,
    });
    if (!signingSecretCreated) {
      signingSecret = webhookRow.signing_secret;
    }
  } else if (webhookRow) {
    signingSecret = webhookRow.signing_secret;
  }

  const keyRecord: PosApiKeyRecord = {
    ...keyRow,
    environment: 'sandbox',
    key_prefix: keyRow.sandbox_key_prefix ?? keyRow.key_prefix,
  };

  if (!webhookRow) {
    throw new Error('Failed to resolve partner_webhooks row after apply');
  }

  return {
    apiKeyRowId: keyRow.id,
    webhookRowId: webhookRow.id,
    apiToken,
    signingSecret,
    tokenCreated,
    signingSecretCreated,
    keyRecord,
  };
}

export async function fetchOnboardingState(prisma: PrismaClient, restaurantId: number) {
  const credentialRow = await prisma.partner_api_keys.findFirst({
    where: { restaurant_id: new Prisma.Decimal(restaurantId) },
    orderBy: { id: 'desc' },
    select: {
      id: true,
      sandbox_key_prefix: true,
      sandbox_secret_hash: true,
      sandbox_token_encrypted: true,
      revoked_at: true,
    },
  });
  const webhookRow = await prisma.partner_webhooks.findFirst({
    where: { restaurant_id: new Prisma.Decimal(restaurantId) },
    orderBy: { id: 'desc' },
  });
  return { credentialRow, webhookRow };
}

export function summarizePlanActions(plan: OnboardingPlan): string[] {
  return plan.actions.map((a) => {
    switch (a.type) {
      case 'create_api_key':
        return 'Create sandbox POS API key (gz_test_…) with orders:read + orders:write';
      case 'reuse_api_key':
        return `Reuse sandbox API key row #${a.keyId} (prefix ${a.keyPrefix ?? 'n/a'})`;
      case 'create_connection':
        return 'Create webhook connection (inactive, placeholder URL, 3 events, new signing secret)';
      case 'update_connection':
        return `Update webhook #${a.connectionId}: ${a.changes.join('; ')}`;
      case 'reuse_connection':
        return `Reuse webhook connection #${a.connectionId} (no changes needed)`;
      case 'noop':
        return a.detail;
      default:
        return JSON.stringify(a);
    }
  });
}

export function connectionEventsForDisplay(events: string): string[] {
  return parseEventsJson(events);
}