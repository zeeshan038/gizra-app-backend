import { createHash } from 'crypto';
import prisma from '../../config/database';

function advisoryLockKey(userId: number, idempotencyKey: string): bigint {
  const h = createHash('sha256').update(`${userId}:${idempotencyKey}`).digest();
  return h.readBigInt64BE(0);
}

export async function withCheckoutIdempotencyLock<T>(
  userId: number,
  idempotencyKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const lockId = advisoryLockKey(userId, idempotencyKey);
  await prisma.$executeRaw`SELECT pg_advisory_lock(${lockId})`;
  try {
    return await fn();
  } finally {
    await prisma.$executeRaw`SELECT pg_advisory_unlock(${lockId})`;
  }
}