import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { CUSTOMER_WALLET_EXPIRY_POLL_MS } from './constants';
import { expireWalletCreditBucket } from './customerWalletService';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

const BATCH_SIZE = 50;

export async function expireDueWalletCreditBuckets(now = new Date()): Promise<number> {
  const rows = await prisma.wallet_credit_buckets.findMany({
    where: {
      remaining_amount: { gt: 0 },
      expires_at: { not: null, lte: now },
    },
    select: { id: true },
    orderBy: { expires_at: 'asc' },
    take: BATCH_SIZE,
  });

  let expired = 0;
  for (const row of rows) {
    try {
      const did = await prisma.$transaction(async (tx) => {
        return expireWalletCreditBucket(tx, row.id, now);
      });
      if (did) expired += 1;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError) {
        console.error('[customer-wallet] expiry bucket failed', row.id.toString(), err.message);
      } else {
        console.error('[customer-wallet] expiry bucket failed', row.id.toString(), err);
      }
    }
  }
  return expired;
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const n = await expireDueWalletCreditBuckets();
    if (n > 0) {
      console.log(`[customer-wallet] expired ${n} credit bucket(s)`);
    }
  } catch (err) {
    console.error('[customer-wallet] expiry worker tick failed', err);
  } finally {
    ticking = false;
  }
}

export function startCustomerWalletExpiryWorker(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => void tick(), CUSTOMER_WALLET_EXPIRY_POLL_MS);
  console.log(
    `[customer-wallet] expiry worker started (poll ${CUSTOMER_WALLET_EXPIRY_POLL_MS}ms)`
  );
}