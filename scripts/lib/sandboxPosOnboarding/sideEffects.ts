import type { PrismaClient } from '@prisma/client';
import {
  isWhatsappDriverNewOrderEnabled,
  isWhatsappMasterEnabled,
  isWhatsappOrderEnabled,
  isWhatsappRestaurantNewOrderEnabled,
  twilioCredentialsReady,
} from '../../../src/utils/whatsapp/config';
import type { SideEffectAuditIssue } from './types';

function envFlag(name: string): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return false;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/** Audit process env for channels that must stay off during sandbox partner UAT on dev. */
export function auditSandboxSideEffectEnv(): SideEffectAuditIssue[] {
  const issues: SideEffectAuditIssue[] = [];

  if (envFlag('POS_ESCALATION_VOICE_ENABLED') || envFlag('POS_ESCALATION_WHATSAPP_ENABLED')) {
    issues.push({
      code: 'pos_escalation',
      severity: 'error',
      message: 'POS escalation voice/WhatsApp must be disabled on sandbox dev (POS_ESCALATION_*).',
    });
  }

  if (envFlag('WHATSAPP_POS_UNACKED_ESCALATION_ENABLED')) {
    issues.push({
      code: 'whatsapp_pos_escalation',
      severity: 'error',
      message: 'WHATSAPP_POS_UNACKED_ESCALATION_ENABLED must be off on sandbox dev.',
    });
  }

  if (isWhatsappMasterEnabled() && isWhatsappOrderEnabled()) {
    issues.push({
      code: 'whatsapp_order',
      severity: 'error',
      message: 'Customer WhatsApp order notifications must be off (WHATSAPP_ORDER_ENABLED).',
    });
  }

  if (isWhatsappRestaurantNewOrderEnabled() || isWhatsappDriverNewOrderEnabled()) {
    issues.push({
      code: 'whatsapp_ops',
      severity: 'error',
      message: 'Restaurant/driver WhatsApp new-order alerts must be off on sandbox UAT.',
    });
  }

  if (twilioCredentialsReady() && envFlag('WHATSAPP_ENABLED')) {
    issues.push({
      code: 'twilio_whatsapp',
      severity: 'warning',
      message:
        'Twilio WhatsApp credentials are set and WHATSAPP_ENABLED=1 — confirm backend-dev .env keeps flags off.',
    });
  }

  const hypEnv = (process.env.HYP_GOOGLE_PAY_ENVIRONMENT ?? '').trim().toUpperCase();
  if (hypEnv === 'PRODUCTION') {
    issues.push({
      code: 'hyp_live',
      severity: 'error',
      message: 'HYP_GOOGLE_PAY_ENVIRONMENT must not be PRODUCTION on sandbox dev.',
    });
  }

  if (envFlag('HYP_NATIVE_WALLET_CHECKOUT') && !hypEnv) {
    issues.push({
      code: 'hyp_native',
      severity: 'warning',
      message: 'HYP_NATIVE_WALLET_CHECKOUT is on without TEST — verify Hyp uses sandbox terminal on dev.',
    });
  }

  return issues;
}

/** When Firebase project is set, warn if it matches known production project id pattern (optional env). */
export function auditFirebaseProject(): SideEffectAuditIssue[] {
  const issues: SideEffectAuditIssue[] = [];
  const prodMarker = process.env.SANDBOX_ONBOARDING_FORBIDDEN_FIREBASE_PROJECT_ID?.trim();
  const current = process.env.FIREBASE_PROJECT_ID?.trim();
  if (prodMarker && current && current === prodMarker) {
    issues.push({
      code: 'firebase_prod_project',
      severity: 'error',
      message: 'FIREBASE_PROJECT_ID matches forbidden production project for sandbox onboarding.',
    });
  }
  return issues;
}

export async function auditDatabasePaymentFlags(
  prisma: PrismaClient
): Promise<SideEffectAuditIssue[]> {
  const issues: SideEffectAuditIssue[] = [];
  try {
    const rows = await prisma.business_settings.findMany({
      where: {
        key: {
          in: [
            'digital_payment',
            'cash_on_delivery',
            'wallet_status',
            'partial_payment_status',
          ],
        },
      },
      select: { key: true, value: true },
    });
    for (const row of rows) {
      const val = (row.value ?? '').toString().trim();
      if (row.key === 'digital_payment' && (val === '1' || val.toLowerCase() === 'true')) {
        issues.push({
          code: 'db_digital_payment',
          severity: 'warning',
          message:
            'business_settings.digital_payment is enabled — use COD/wallet-only test orders or Hyp TEST on dev.',
        });
      }
    }
  } catch {
  }
  return issues;
}

export function formatSideEffectReport(issues: SideEffectAuditIssue[]): string {
  if (!issues.length) return 'Side-effect audit: OK (no blocking issues in this environment snapshot).';
  return issues
    .map((i) => `[${i.severity}] ${i.code}: ${i.message}`)
    .join('\n');
}

/**
 * When onboarding targets backend-dev, audit the operator workstation .env only if
 * SANDBOX_ONBOARDING_AUDIT_LOCAL_ENV=1; otherwise require explicit confirmation that
 * backend-dev server flags are safe (WhatsApp/voice/Hyp TEST).
 */
export function auditOnboardingSideEffects(apiBase: string): SideEffectAuditIssue[] {
  let apiHost = '';
  try {
    apiHost = new URL(apiBase).hostname.toLowerCase();
  } catch {
    apiHost = '';
  }

  const issues: SideEffectAuditIssue[] = [...auditFirebaseProject()];

  if (apiHost === 'backend-dev.gizra.app') {
    if (process.env.SANDBOX_ONBOARDING_CONFIRM_REMOTE_DEV_SIDE_EFFECTS !== '1') {
      issues.push({
        code: 'confirm_remote_side_effects',
        severity: 'error',
        message:
          'Set SANDBOX_ONBOARDING_CONFIRM_REMOTE_DEV_SIDE_EFFECTS=1 after confirming backend-dev has POS_API_ENV=sandbox, WhatsApp order/voice escalation off, and Hyp TEST (not PRODUCTION).',
      });
    }
    if (process.env.SANDBOX_ONBOARDING_AUDIT_LOCAL_ENV === '1') {
      issues.push(...auditSandboxSideEffectEnv());
    }
    return issues;
  }

  issues.push(...auditSandboxSideEffectEnv());
  return issues;
}