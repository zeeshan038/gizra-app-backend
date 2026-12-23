import { resolvePosApiEnv } from '../auth/token';
import { isHypTestTerminalMasof } from '../../payment/hypEmbedCheckoutConfig';

/**
 * Partner-specific sandbox isolation.
 * Default is off: existing development restaurants keep current side effects.
 * Enable only for listed restaurant IDs, and only when POS_API_ENV=sandbox.
 */
export function parseSandboxIsolatedRestaurantIds(
  raw: string | undefined = process.env.POS_SANDBOX_ISOLATED_RESTAURANT_IDS
): number[] {
  if (!raw?.trim()) return [];
  return [
    ...new Set(
      raw
        .split(',')
        .map((part) => Number(part.trim()))
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];
}

export function isPartnerSandboxIsolationEnabled(): boolean {
  return (process.env.POS_API_ENV ?? '').trim().toLowerCase() === 'sandbox';
}

export function isPartnerSandboxIsolatedRestaurant(
  restaurantId: number | bigint | string | null | undefined
): boolean {
  if (!isPartnerSandboxIsolationEnabled()) return false;
  if (resolvePosApiEnv() !== 'sandbox') return false;
  const id = Number(restaurantId);
  if (!Number.isInteger(id) || id <= 0) return false;
  return parseSandboxIsolatedRestaurantIds().includes(id);
}

export function sandboxDigitalPaymentBlockReason(
  restaurantId: number | bigint | string | null | undefined
): string | null {
  if (!isPartnerSandboxIsolatedRestaurant(restaurantId)) return null;
  const masof = (process.env.HYP_MASOF ?? '').trim();
  if (isHypTestTerminalMasof(masof)) return null;
  return 'Sandbox partner orders cannot use live digital payment. Use wallet, or configure the Hyp TEST terminal.';
}
