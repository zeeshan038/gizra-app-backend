import prisma from '../../../config/database';
import { fromMilli, toMilli } from '../../customerWallet/money';
import { publicMediaUrl } from '../../mediaStorage';

const MAX_LOTS = 200;

/** Balance and credit breakdown of one customer. Read-only; null when the customer is missing. */
export async function customerWalletOverview(customerId: number, now = new Date()) {
  const [user, buckets] = await prisma.$transaction(
    [
      prisma.users.findUnique({ where: { id: BigInt(customerId) } }),
      prisma.wallet_credit_buckets.findMany({
        where: { user_id: customerId, remaining_amount: { gt: 0 } },
        orderBy: [{ expires_at: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      }),
    ],
    { isolationLevel: 'RepeatableRead' }
  );
  if (!user) return null;

  const balance = toMilli(user.wallet_balance);
  let bucketTotal = 0n;
  let permanent = 0n;
  let expiring = 0n;
  let expired = 0n;
  const sources = new Map<string, bigint>();
  for (const b of buckets) {
    const left = toMilli(b.remaining_amount);
    bucketTotal += left;
    if (!b.expires_at) permanent += left;
    else if (b.expires_at > now) expiring += left;
    else {
      expired += left; // Not spendable; the expiry worker removes it shortly.
      continue;
    }
    sources.set(b.credit_source, (sources.get(b.credit_source) ?? 0n) + left);
  }
  // Balances older than credit lots get a permanent lot on the next wallet change.
  if (bucketTotal === 0n && balance > 0n) {
    permanent = balance;
    sources.set('legacy_backfill', balance);
  }

  return {
    customer: {
      id: Number(user.id),
      name: [user.f_name, user.l_name].filter(Boolean).join(' ') || 'Incomplete profile',
      email: user.email,
      phone: user.phone,
      image: publicMediaUrl(user.image),
      status: user.status,
      zone_id: user.zone_id != null ? Number(user.zone_id) : null,
      loyalty_point: Number(user.loyalty_point),
      created_at: user.created_at,
    },
    wallet_balance: fromMilli(balance),
    available_balance: fromMilli(permanent + expiring),
    permanent_balance: fromMilli(permanent),
    expiring_balance: fromMilli(expiring),
    pending_expiry: fromMilli(expired),
    next_expiry_at: buckets.find((b) => b.expires_at && b.expires_at > now)?.expires_at ?? null,
    by_source: [...sources].map(([credit_source, amount]) => ({
      credit_source,
      amount: fromMilli(amount),
    })),
    credits: buckets.slice(0, MAX_LOTS).map((b) => ({
      id: b.id.toString(),
      credit_source: b.credit_source,
      description: b.description,
      original_amount: Number(b.original_amount),
      remaining_amount: Number(b.remaining_amount),
      expires_at: b.expires_at,
      created_at: b.created_at,
    })),
  };
}
