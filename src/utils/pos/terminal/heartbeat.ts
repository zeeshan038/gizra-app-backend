import prisma from '../../../config/database';
import { POS_APP_VERSION_MAX_LEN, POS_TERMINAL_ID_MAX_LEN } from './config';

export function normalizePosTerminalId(terminalId: string): string | null {
  const trimmed = terminalId.trim();
  if (!trimmed || trimmed.length > POS_TERMINAL_ID_MAX_LEN) return null;
  return trimmed;
}

export function normalizePosAppVersion(appVersion: string | undefined | null): string | null {
  if (appVersion == null) return null;
  const trimmed = appVersion.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, POS_APP_VERSION_MAX_LEN);
}

/** Upsert terminal row and refresh last_seen_at (server clock). */
export async function recordPosTerminalHeartbeat(input: {
  restaurantId: number;
  vendorId: number;
  terminalId: string;
  appVersion?: string | null;
}): Promise<{ ok: true } | { ok: false; code: 'invalid_terminal_id' }> {
  const terminalId = normalizePosTerminalId(input.terminalId);
  if (!terminalId) {
    return { ok: false, code: 'invalid_terminal_id' };
  }
  const appVersion = normalizePosAppVersion(input.appVersion);
  const now = new Date();

  await prisma.$executeRaw`
    INSERT INTO pos_terminals (
      restaurant_id, vendor_id, terminal_id, app_version,
      last_seen_at, created_at, updated_at
    ) VALUES (
      CAST(${String(input.restaurantId)} AS numeric),
      CAST(${String(input.vendorId)} AS numeric),
      ${terminalId},
      ${appVersion},
      ${now},
      ${now},
      ${now}
    )
    ON CONFLICT (restaurant_id, terminal_id) DO UPDATE SET
      vendor_id = EXCLUDED.vendor_id,
      app_version = COALESCE(EXCLUDED.app_version, pos_terminals.app_version),
      last_seen_at = EXCLUDED.last_seen_at,
      updated_at = EXCLUDED.updated_at
  `;

  return { ok: true };
}

/** Update last_ack_at after a valid POS order acknowledgement. */
export async function recordPosTerminalAckTouch(input: {
  restaurantId: number;
  vendorId: number;
  terminalId: string;
}): Promise<void> {
  const terminalId = normalizePosTerminalId(input.terminalId);
  if (!terminalId) return;
  const now = new Date();

  await prisma.$executeRaw`
    INSERT INTO pos_terminals (
      restaurant_id, vendor_id, terminal_id, last_seen_at, last_ack_at,
      created_at, updated_at
    ) VALUES (
      CAST(${String(input.restaurantId)} AS numeric),
      CAST(${String(input.vendorId)} AS numeric),
      ${terminalId},
      ${now},
      ${now},
      ${now},
      ${now}
    )
    ON CONFLICT (restaurant_id, terminal_id) DO UPDATE SET
      vendor_id = EXCLUDED.vendor_id,
      last_ack_at = EXCLUDED.last_ack_at,
      last_seen_at = GREATEST(pos_terminals.last_seen_at, EXCLUDED.last_seen_at),
      updated_at = EXCLUDED.updated_at
  `;
}