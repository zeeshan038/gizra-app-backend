import { execFile } from 'child_process';
import { promisify } from 'util';
import type { SideEffectAuditIssue } from './types';
import { fetchPublicApiFingerprint } from './dbIdentity';

const execFileAsync = promisify(execFile);

const SAFE_ENV_KEYS = [
  'POS_API_ENV',
  'NODE_ENV',
  'WHATSAPP_ENABLED',
  'WHATSAPP_ORDER_ENABLED',
  'WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED',
  'WHATSAPP_DRIVER_NEW_ORDER_ENABLED',
  'WHATSAPP_POS_UNACKED_ESCALATION_ENABLED',
  'POS_ESCALATION_ENABLED',
  'POS_ESCALATION_VOICE_ENABLED',
  'POS_ESCALATION_WHATSAPP_ENABLED',
  'HYP_GOOGLE_PAY_ENVIRONMENT',
  'HYP_MASOF',
  'FIREBASE_PROJECT_ID',
  'POS_SANDBOX_ISOLATED_RESTAURANT_IDS',
  'APP_MODE',
] as const;

function envFlagOn(value: string | undefined): boolean {
  const v = (value ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

function parsePrintenv(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split('\n')) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    out[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return out;
}

export async function auditBackendDevPublicConfig(input: {
  apiBase: string;
  restaurantId: number;
  restaurantLat: string;
  restaurantLng: string;
}): Promise<SideEffectAuditIssue[]> {
  const issues: SideEffectAuditIssue[] = [];
  const dev = await fetchPublicApiFingerprint(
    input.apiBase,
    input.restaurantId,
    input.restaurantLat,
    input.restaurantLng
  );

  if (dev.digitalPayment) {
    issues.push({
      code: 'dev_digital_payment_enabled',
      severity: 'warning',
      message:
        'backend-dev has digital_payment enabled. Partner-specific isolation must block live Hyp charges for the sandbox restaurant.',
    });
  }
  if (!dev.cashOnDelivery) {
    issues.push({
      code: 'dev_cod_disabled',
      severity: 'warning',
      message:
        'backend-dev has cash_on_delivery disabled. Sandbox UAT should use wallet or Hyp TEST, never a live terminal.',
    });
  }
  return issues;
}

export async function auditBackendDevServerEnvViaSsh(input: {
  restaurantId: number;
}): Promise<{ issues: SideEffectAuditIssue[]; inspected: boolean; detail: string }> {
  const host = process.env.SANDBOX_ONBOARDING_SSH_HOST?.trim() || 'root@167.233.245.44';
  const remoteCmd = [
    'docker inspect gizra-dev-postgres --format "{{.Name}} {{.State.Status}}"',
    'docker exec gizra-dev-backend printenv',
  ].join(' && ');

  try {
    const { stdout } = await execFileAsync(
      'ssh',
      ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12', host, remoteCmd],
      { timeout: 20000, maxBuffer: 1024 * 1024 }
    );
    const lines = stdout.split('\n');
    const containerLine = lines[0] ?? '';
    if (!containerLine.includes('gizra-dev-postgres') || !containerLine.includes('running')) {
      return {
        inspected: false,
        detail: `SSH connected but gizra-dev-postgres is not running (${containerLine || 'no inspect output'}).`,
        issues: [
          {
            code: 'dev_postgres_container',
            severity: 'error',
            message: 'gizra-dev-postgres is not running on the development host.',
          },
        ],
      };
    }

    const env = parsePrintenv(lines.slice(1).join('\n'));
    const snapshot: Record<string, string> = {};
    for (const key of SAFE_ENV_KEYS) {
      if (key === 'HYP_MASOF') {
        snapshot[key] = env[key] === '0010362018' ? 'TEST_TERMINAL' : env[key] ? 'NON_TEST_OR_SET' : '';
      } else if (key === 'FIREBASE_PROJECT_ID') {
        snapshot[key] = env[key] ? 'set' : '';
      } else {
        snapshot[key] = env[key] ?? '';
      }
    }

    const issues: SideEffectAuditIssue[] = [];
    if ((env.POS_API_ENV ?? '').trim().toLowerCase() !== 'sandbox') {
      issues.push({
        code: 'remote_pos_api_env',
        severity: 'error',
        message: 'backend-dev POS_API_ENV must be explicitly sandbox.',
      });
    }

    const isolated = (env.POS_SANDBOX_ISOLATED_RESTAURANT_IDS ?? '')
      .split(',')
      .map((s) => Number(s.trim()))
      .includes(input.restaurantId);

    const liveSideEffects =
      (envFlagOn(env.WHATSAPP_ENABLED) && envFlagOn(env.WHATSAPP_ORDER_ENABLED)) ||
      envFlagOn(env.WHATSAPP_RESTAURANT_NEW_ORDER_ENABLED) ||
      envFlagOn(env.WHATSAPP_DRIVER_NEW_ORDER_ENABLED) ||
      (envFlagOn(env.POS_ESCALATION_ENABLED) && envFlagOn(env.POS_ESCALATION_VOICE_ENABLED)) ||
      (env.HYP_GOOGLE_PAY_ENVIRONMENT ?? '').toUpperCase() === 'PRODUCTION' ||
      (env.HYP_MASOF && env.HYP_MASOF !== '0010362018');

    if (liveSideEffects && !isolated) {
      issues.push({
        code: 'remote_live_side_effects',
        severity: 'error',
        message:
          'backend-dev currently has live-like payment/WhatsApp/voice/Hyp flags, and restaurant is not in POS_SANDBOX_ISOLATED_RESTAURANT_IDS. Enable partner-specific isolation; do not globally disable development flags without approval.',
      });
    } else if (liveSideEffects && isolated) {
      issues.push({
        code: 'remote_partner_isolation_required',
        severity: 'warning',
        message:
          'backend-dev has live-like flags; partner isolation allowlist includes this restaurant. Isolation code must be deployed before test orders.',
      });
    }

    if ((env.NODE_ENV ?? '').toLowerCase() === 'production') {
      issues.push({
        code: 'remote_sms_node_env',
        severity: 'error',
        message: 'backend-dev NODE_ENV is production, so SMS would send for real.',
      });
    }

    return {
      inspected: true,
      detail: `backend-dev container env inspected (non-secret flags only): ${JSON.stringify(snapshot)}`,
      issues,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return {
      inspected: false,
      detail: `Could not inspect backend-dev server env over SSH (${msg}).`,
      issues: [
        {
          code: 'remote_env_unverified',
          severity: 'error',
          message:
            'Cannot verify backend-dev WhatsApp/SMS/voice/FCM/Hyp/dispatch flags without SSH to gizra-dev-backend. Refusing to treat sandbox isolation as confirmed.',
        },
      ],
    };
  }
}
