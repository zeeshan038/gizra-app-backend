import prisma from '../../config/database';
import {
  abandonedCartMinutes,
  abandonedCartPollMs,
  abandonedCartRetrySkippedHours,
  isAbandonedCartEnabled,
  isAbandonedCartReminderEnabled,
  isWhatsappCartRecoveryEnabled,
} from './config';
import { deliverWhatsappCartRecovery } from './whatsappRecovery';
import { isWhatsappCartTwilioEnabled } from '../whatsapp/config';
import { isPhoneOtpVerified, isValidCustomerPhone } from '../consumer/whatsappConsent';

let workerTimer: NodeJS.Timeout | null = null;
let ticking = false;

/** Skip reasons the customer can fix themselves. */
const RETRYABLE_SKIP_REASONS = [
  'marketing_opt_out',
  'missing_customer_phone',
  'invalid_phone',
  'phone_not_verified',
];

/**
 * Re-try recently skipped carts once the customer has opted in and has a usable phone.
 * At most one reminder per customer, and only for their newest, still non-empty cart.
 */
export async function retryNowEligibleCarts(): Promise<void> {
  if (!isAbandonedCartReminderEnabled()) return;
  if (!isWhatsappCartTwilioEnabled() && !isWhatsappCartRecoveryEnabled()) return;
  const hours = abandonedCartRetrySkippedHours();
  if (!hours) return;
  const since = new Date(Date.now() - hours * 3600_000);

  const skipped = await prisma.abandoned_cart_sessions.findMany({
    where: {
      status: 'abandoned',
      whatsapp_status: 'skipped',
      whatsapp_last_error: { in: RETRYABLE_SKIP_REASONS },
      abandoned_at: { gte: since },
    },
    orderBy: { id: 'desc' },
    take: 500,
  });
  if (!skipped.length) return;

  const users = await prisma.users.findMany({
    where: {
      id: { in: skipped.map((s) => BigInt(Number(s.user_id))) },
      whatsapp_marketing_opt_in: true,
    },
    select: { id: true, phone: true, phone_verified_number: true },
  });
  const eligible = new Set(
    users.filter((u) => isValidCustomerPhone(u.phone) && isPhoneOtpVerified(u)).map((u) => Number(u.id))
  );

  for (const row of skipped) {
    const userId = Number(row.user_id);
    if (!eligible.delete(userId)) continue;

    const newer = await prisma.abandoned_cart_sessions.findFirst({
      where: { user_id: row.user_id, id: { gt: row.id } },
      select: { id: true },
    });
    if (newer) continue;
    const reminded = await prisma.abandoned_cart_sessions.findFirst({
      where: { user_id: row.user_id, whatsapp_sent_at: { gte: since } },
      select: { id: true },
    });
    if (reminded) continue;
    const itemsLeft = await prisma.carts.count({ where: { user_id: userId, is_guest: false } });
    if (!itemsLeft) continue;

    await deliverWhatsappCartRecovery(row.id);
  }
}

export async function processAbandonedCarts(limit = 50): Promise<number> {
  if (!isAbandonedCartEnabled()) return 0;

  const minutes = abandonedCartMinutes();
  const cutoff = new Date(Date.now() - minutes * 60_000);
  const now = new Date();

  const due = await prisma.abandoned_cart_sessions.findMany({
    where: {
      status: 'active',
      last_activity_at: { lte: cutoff },
    },
    orderBy: { last_activity_at: 'asc' },
    take: limit,
  });

  let processed = 0;
  for (const row of due) {
    // Claim only if still active and idle: the customer may have ordered or changed the cart
    const claim = await prisma.abandoned_cart_sessions.updateMany({
      where: { id: row.id, status: 'active', last_activity_at: { lte: cutoff } },
      data: {
        status: 'abandoned',
        abandoned_at: now,
        updated_at: now,
        whatsapp_status: 'pending',
      },
    });
    if (!claim.count) continue;
    processed += 1;
    await deliverWhatsappCartRecovery(row.id);
  }

  // Retry failed deliveries (webhook was down / keys added later)
  const retry = await prisma.abandoned_cart_sessions.findMany({
    where: {
      status: 'abandoned',
      whatsapp_status: { in: ['failed', 'pending'] },
      abandoned_at: { not: null },
      whatsapp_attempts: { lt: 8 },
    },
    orderBy: { abandoned_at: 'asc' },
    take: 20,
  });
  for (const row of retry) {
    await deliverWhatsappCartRecovery(row.id);
  }

  await retryNowEligibleCarts();

  return processed;
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await processAbandonedCarts();
  } catch (err) {
    console.error('[analytics] abandoned cart worker tick failed', err);
  } finally {
    ticking = false;
  }
}

export function startAbandonedCartWorker(): void {
  if (workerTimer) return;
  if (!isAbandonedCartEnabled()) {
    console.info('[analytics] abandoned cart worker not started (ABANDONED_CART_ENABLED off)');
    return;
  }
  const ms = abandonedCartPollMs();
  console.info(
    `[analytics] abandoned cart worker started (poll=${ms}ms, idle=${abandonedCartMinutes()}m)`
  );
  void tick();
  workerTimer = setInterval(() => {
    void tick();
  }, ms);
}

export function stopAbandonedCartWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
}
