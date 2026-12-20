/** Wallet amounts use schema Decimal(24,3) — arithmetic in milli-units (×1000). */
const SCALE = 1000;

export function toMilli(amount: number | string | bigint | { toString(): string }): bigint {
  const n = Number(amount);
  if (!Number.isFinite(n)) return 0n;
  return BigInt(Math.round(n * SCALE));
}

export function fromMilli(milli: bigint): number {
  return Number(milli) / SCALE;
}

export function milliToDecimal(milli: bigint): string {
  const neg = milli < 0n;
  const abs = neg ? -milli : milli;
  const whole = abs / BigInt(SCALE);
  const frac = abs % BigInt(SCALE);
  const fracStr = frac.toString().padStart(3, '0');
  return `${neg ? '-' : ''}${whole}.${fracStr}`;
}

export function addMilli(a: bigint, b: bigint): bigint {
  return a + b;
}

export function subMilli(a: bigint, b: bigint): bigint {
  return a - b;
}

export function minMilli(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}