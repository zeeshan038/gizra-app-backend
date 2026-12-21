export type CreditBalances = {
  available: number;
  reserved: number;
};

export function assertNonNegativeBalances(balances: CreditBalances, label = 'account'): void {
  if (balances.available < 0 || balances.reserved < 0) {
    throw new Error(`${label}: negative balance not allowed`);
  }
}

/** Apply a credit grant (free trial or manual bonus). */
export function applyCreditGrant(
  balances: CreditBalances,
  amount: number
): CreditBalances {
  if (amount <= 0 || !Number.isInteger(amount)) {
    throw new Error('grant amount must be a positive integer');
  }
  const next = { available: balances.available + amount, reserved: balances.reserved };
  assertNonNegativeBalances(next);
  return next;
}

/** Move one credit from available into reserved. */
export function applyReserveOne(balances: CreditBalances): CreditBalances {
  if (balances.available < 1) {
    throw new Error('insufficient available credits to reserve');
  }
  const next = {
    available: balances.available - 1,
    reserved: balances.reserved + 1,
  };
  assertNonNegativeBalances(next);
  return next;
}

/** Burn one reserved credit (approval). */
export function applyConsumeReserved(balances: CreditBalances): CreditBalances {
  if (balances.reserved < 1) {
    throw new Error('insufficient reserved credits to consume');
  }
  const next = {
    available: balances.available,
    reserved: balances.reserved - 1,
  };
  assertNonNegativeBalances(next);
  return next;
}

/** Return one reserved credit to available (rejection). */
export function applyReleaseReserved(balances: CreditBalances): CreditBalances {
  if (balances.reserved < 1) {
    throw new Error('insufficient reserved credits to release');
  }
  const next = {
    available: balances.available + 1,
    reserved: balances.reserved - 1,
  };
  assertNonNegativeBalances(next);
  return next;
}