import { getHyperPayConfig } from './hyperPayConfig';

/** Embedded HYP checkout (iframe wrapper). Off unless HYP_EMBED_CHECKOUT=1. */
export function isHypEmbedCheckoutEnabled(): boolean {
  return process.env.HYP_EMBED_CHECKOUT === '1';
}

/** Default embed session TTL (ms). Override with HYP_EMBED_SESSION_TTL_MS. */
export function hypEmbedSessionTtlMs(): number {
  const raw = Number(process.env.HYP_EMBED_SESSION_TTL_MS ?? 20 * 60 * 1000);
  if (!Number.isFinite(raw) || raw < 60_000) return 20 * 60 * 1000;
  return Math.min(raw, 60 * 60 * 1000);
}

/** Optional Apple Pay association file (absolute path on server). */
export function hypApplePayDomainAssociationPath(): string | null {
  const p = process.env.HYP_APPLE_PAY_DOMAIN_ASSOCIATION_PATH?.trim();
  return p || null;
}

/**
 * Optional Apple Pay iframe parent script URL from Hyp Pay portal/docs.
 * Not injected unless set — avoids inventing undocumented script endpoints.
 */
export function hypApplePayIntegrationScriptUrl(): string | null {
  const p = process.env.HYP_APPLE_PAY_INTEGRATION_SCRIPT_URL?.trim();
  return p || null;
}

/** Block dev POC when masof looks like a known production terminal pattern (guardrail only). */
export function isHypTestTerminalMasof(masof: string): boolean {
  const m = masof.trim();
  if (!m) return false;
  if (m === '0010362018') return true;
  const allow = process.env.HYP_EMBED_POC_ALLOWED_MASOF?.trim();
  if (allow && m === allow) return true;
  return false;
}

export function assertHypEmbedPocSafeTerminal(): void {
  if (process.env.HYP_EMBED_POC_SKIP_TERMINAL_GUARD === '1') return;
  const { masof } = getHyperPayConfig();
  if (!isHypTestTerminalMasof(masof)) {
    throw new Error(
      `HYP embed POC refused: terminal ${masof} is not the documented test terminal. Set HYP_EMBED_POC_ALLOWED_MASOF or HYP_EMBED_POC_SKIP_TERMINAL_GUARD=1 only for local dev.`
    );
  }
}