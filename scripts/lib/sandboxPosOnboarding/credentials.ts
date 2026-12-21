import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type SandboxPosCredentialBundle = {
  partner: string;
  api_base: string;
  environment: 'sandbox';
  restaurant_id: number;
  zone_id: number;
  restaurant_name: string;
  provider: string;
  external_merchant_id: string;
  api_token: string;
  webhook_signing_secret: string;
  webhook_url: string;
  webhook_active: boolean;
  webhook_events: string[];
  partner_api_key_row_id: string;
  partner_webhook_row_id: string;
  generated_at: string;
  rotate_token: boolean;
  rotate_signing_secret: boolean;
};

export function credentialsDirectory(): string {
  return path.join(__dirname, '..', '..', '..', 'credentials', 'sandbox-pos');
}

export function credentialsFilePath(partnerSlug: string, restaurantId: number): string {
  const stamp = new Date().toISOString().slice(0, 10);
  return path.join(
    credentialsDirectory(),
    `${partnerSlug}-r${restaurantId}-${stamp}.credentials.json`
  );
}

export function writeCredentialBundle(
  filePath: string,
  bundle: SandboxPosCredentialBundle
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const payload = JSON.stringify(bundle, null, 2);
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  fs.chmodSync(filePath, 0o600);
}

export function redactBundleForLog(bundle: SandboxPosCredentialBundle): Record<string, unknown> {
  return {
    partner: bundle.partner,
    api_base: bundle.api_base,
    environment: bundle.environment,
    restaurant_id: bundle.restaurant_id,
    zone_id: bundle.zone_id,
    restaurant_name: bundle.restaurant_name,
    provider: bundle.provider,
    external_merchant_id: bundle.external_merchant_id,
    webhook_url: bundle.webhook_url,
    webhook_active: bundle.webhook_active,
    webhook_events: bundle.webhook_events,
    partner_api_key_row_id: bundle.partner_api_key_row_id,
    partner_webhook_row_id: bundle.partner_webhook_row_id,
    generated_at: bundle.generated_at,
    credentials_file: '(written)',
    api_token: '***redacted***',
    webhook_signing_secret: '***redacted***',
  };
}