import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import { loadOrderForPosKey } from '../../../src/utils/pos/auth/scope';
import type { PosApiKeyRecord } from '../../../src/utils/pos/auth/token';

export type IsolationCheckResult = {
  ok: boolean;
  otherRestaurantId: number | null;
  otherOrderId: string | null;
  detail: string;
};

/**
 * Ensure POS credential cannot load another restaurant's order (DB-level scope).
 */
export async function verifyRestaurantApiIsolation(
  prisma: PrismaClient,
  key: PosApiKeyRecord,
  restaurantId: number
): Promise<IsolationCheckResult> {
  const foreign = await prisma.orders.findFirst({
    where: {
      restaurant_id: { not: new Prisma.Decimal(restaurantId) },
    },
    orderBy: { id: 'desc' },
    select: { id: true, restaurant_id: true },
  });

  if (!foreign) {
    return {
      ok: true,
      otherRestaurantId: null,
      otherOrderId: null,
      detail: 'No foreign orders in DB — isolation check skipped (nothing to cross-test).',
    };
  }

  const foreignRestaurantId = Number(foreign.restaurant_id);
  const order = await loadOrderForPosKey(key, foreign.id);
  const ok = order === null;
  return {
    ok,
    otherRestaurantId: foreignRestaurantId,
    otherOrderId: String(foreign.id),
    detail: ok
      ? `Foreign order ${foreign.id} (restaurant ${foreignRestaurantId}) correctly invisible to token for restaurant ${restaurantId}.`
      : `Isolation failure: token for restaurant ${restaurantId} could load order ${foreign.id} from restaurant ${foreignRestaurantId}.`,
  };
}

/**
 * Pre-credential isolation: prove loadOrderForPosKey is restaurant-scoped
 * using a synthetic key record. Does not create or rotate tokens.
 */
export async function verifyRestaurantScopeBeforeCredentials(
  prisma: PrismaClient,
  restaurantId: number
): Promise<IsolationCheckResult> {
  const syntheticKey = {
    id: BigInt(0),
    restaurant_id: new Prisma.Decimal(restaurantId),
    name: 'sandbox-onboarding-scope-probe',
    key_id: 'probe',
    scopes: JSON.stringify(['orders:read', 'orders:write']),
    environment: 'sandbox',
    provider: 'generic',
    key_prefix: 'gz_test_probe',
    revoked_at: null,
  } satisfies PosApiKeyRecord;

  return verifyRestaurantApiIsolation(prisma, syntheticKey, restaurantId);
}

export async function verifyPosTokenHttpIsolation(input: {
  apiBase: string;
  token: string;
  foreignOrderId: string;
}): Promise<{ ok: boolean; status: number; detail: string }> {
  const url = `${input.apiBase.replace(/\/$/, '')}/api/v1/pos/orders/${input.foreignOrderId}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${input.token}`, Accept: 'application/json' },
  });
  const ok = res.status === 404;
  return {
    ok,
    status: res.status,
    detail: ok
      ? `HTTP isolation OK: GET foreign order returned 404.`
      : `HTTP isolation failed: expected 404, got ${res.status} for order ${input.foreignOrderId}.`,
  };
}