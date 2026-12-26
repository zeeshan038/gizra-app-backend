import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { AdminCreditType, assertFutureExpiry, changeWalletByAdmin, sha256 } from './adminAdjust';
import { CustomerWalletError } from './errors';
import { fromMilli, toMilli } from './money';

/** `logs` rows holding a bulk grant's fixed recipient list, so a retry pays the same people. */
const BULK_LOG_MODEL = 'wallet_bulk_credit';
export const BULK_MAX_RECIPIENTS = 20_000;
const PREVIEW_ROWS = 50;
/** Stay below proxy timeouts; the caller repeats the request until `completed`. */
const TIME_BUDGET_MS = 20_000;
const PARALLEL = 4;

export type BulkRecipients = { customer_ids?: number[]; zone_id?: number };

type Manifest = {
  fingerprint: string;
  customer_ids: number[];
  zone_id: number | null;
  recipient_count: number;
  amount: number;
  total_amount: number;
  reason: string;
  credit_type: AdminCreditType;
  expires_at: string | null;
};

function eligibleWhere(r: BulkRecipients): Prisma.usersWhereInput {
  return r.zone_id != null
    ? { status: true, zone_id: r.zone_id }
    : { status: true, id: { in: (r.customer_ids ?? []).map((id) => BigInt(id)) } };
}

async function resolveRecipients(
  db: Prisma.TransactionClient,
  r: BulkRecipients,
  amount: number
) {
  const rows = await db.users.findMany({
    where: eligibleWhere(r),
    select: { id: true },
    orderBy: { id: 'asc' },
    take: BULK_MAX_RECIPIENTS + 1,
  });
  if (rows.length > BULK_MAX_RECIPIENTS) {
    throw new CustomerWalletError(
      `A bulk credit is limited to ${BULK_MAX_RECIPIENTS} customers`,
      'invalid_amount'
    );
  }
  const ids = rows.map((u) => Number(u.id));
  const amountMilli = toMilli(amount);
  return {
    ids,
    total: fromMilli(amountMilli * BigInt(ids.length)),
    /** Changes when the recipients or the amount change. */
    token: sha256(`${amountMilli}:${ids.join(',')}`),
  };
}

export async function previewBulkWalletCredit(r: BulkRecipients, amount: number) {
  const { ids, total, token } = await resolveRecipients(prisma, r, amount);
  const customers = await prisma.users.findMany({
    where: { id: { in: ids.slice(0, PREVIEW_ROWS).map((id) => BigInt(id)) } },
    select: { id: true, f_name: true, l_name: true, phone: true, wallet_balance: true },
    orderBy: { id: 'asc' },
  });
  return {
    recipient_count: ids.length,
    /** Selected customers that are inactive or no longer exist. */
    excluded_count: r.customer_ids ? new Set(r.customer_ids).size - ids.length : 0,
    amount_per_customer: amount,
    total_amount: total,
    preview_token: token,
    /** First 50 recipients. */
    customers: customers.map((u) => ({
      id: Number(u.id),
      name: [u.f_name, u.l_name].filter(Boolean).join(' ') || 'Incomplete profile',
      phone: u.phone,
      wallet_balance: Number(u.wallet_balance),
    })),
  };
}

const bulkLedgerKey = (bulkId: string, customerId: number) => `admin_bulk:${bulkId}:${customerId}`;

async function creditedCustomerIds(bulkId: string, ids: number[]): Promise<Set<number>> {
  const done = new Set<number>();
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await prisma.wallet_ledger_idempotency.findMany({
      where: { idempotency_key: { in: ids.slice(i, i + 1000).map((id) => bulkLedgerKey(bulkId, id)) } },
      select: { user_id: true },
    });
    for (const row of rows) done.add(Number(row.user_id));
  }
  return done;
}

/**
 * Credits every recipient at most once per idempotency key. Recipients are fixed by the first
 * request; repeating it with the same key continues where the previous one stopped.
 */
export async function bulkCreditWalletsByAdmin(
  params: BulkRecipients & {
    adminId: number;
    amount: number;
    reason: string;
    creditType: AdminCreditType;
    expiresAt?: Date | null;
    idempotencyKey: string;
    previewToken: string;
    ip?: string | null;
  }
) {
  const deadline = Date.now() + TIME_BUDGET_MS;
  const keyRef = `bulk-credit:${sha256(params.idempotencyKey)}`;
  const expiresAt = params.expiresAt?.toISOString() ?? null;
  const fingerprint = sha256(
    JSON.stringify([
      [...new Set(params.customer_ids ?? [])].sort((a, b) => a - b),
      params.zone_id ?? null,
      params.amount,
      params.reason,
      params.creditType,
      expiresAt,
    ])
  );

  const { bulkId, manifest } = await prisma.$transaction(async (tx) => {
    // Two first requests with one key must not both create a manifest.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${keyRef}, 0))`;
    const prior = await tx.logs.findFirst({
      where: { model: BULK_LOG_MODEL, action_details: keyRef },
    });
    if (prior) {
      const saved = JSON.parse(prior.after_state ?? '{}') as Manifest;
      if (saved.fingerprint !== fingerprint) {
        throw new CustomerWalletError(
          'This idempotency key was already used for a different bulk credit',
          'idempotency_conflict'
        );
      }
      return { bulkId: prior.id.toString(), manifest: saved };
    }

    assertFutureExpiry(params.expiresAt);
    const { ids, total, token } = await resolveRecipients(tx, params, params.amount);
    if (!ids.length) throw new CustomerWalletError('No eligible customers', 'invalid_amount');
    if (token !== params.previewToken) {
      throw new CustomerWalletError(
        'The eligible customers or amount changed since the preview. Preview again.',
        'idempotency_conflict'
      );
    }
    const created: Manifest = {
      fingerprint,
      customer_ids: ids,
      zone_id: params.zone_id ?? null,
      recipient_count: ids.length,
      amount: params.amount,
      total_amount: total,
      reason: params.reason,
      credit_type: params.creditType,
      expires_at: expiresAt,
    };
    const now = new Date();
    const row = await tx.logs.create({
      data: {
        logable_id: params.adminId,
        logable_type: 'App\\Models\\Admin',
        action_type: 'wallet_bulk_credit',
        model: BULK_LOG_MODEL,
        model_id: 0,
        action_details: keyRef,
        ip_address: params.ip ?? null,
        after_state: JSON.stringify(created),
        created_at: now,
        updated_at: now,
      },
    });
    return { bulkId: row.id.toString(), manifest: created };
  });

  const ids = manifest.customer_ids;
  const done = await creditedCustomerIds(bulkId, ids);
  const pending = ids.filter((id) => !done.has(id));
  // A resumed grant must not hand out credit that has already expired.
  if (pending.length) assertFutureExpiry(params.expiresAt);

  let creditedNow = 0;
  let skipped = 0;
  let failed = 0;
  for (let i = 0; i < pending.length && Date.now() < deadline; i += PARALLEL) {
    await Promise.all(
      pending.slice(i, i + PARALLEL).map(async (customerId) => {
        try {
          const result = await changeWalletByAdmin(
            {
              direction: 'credit',
              adminId: params.adminId,
              customerId,
              amount: manifest.amount,
              reason: manifest.reason,
              creditType: manifest.credit_type,
              expiresAt: params.expiresAt,
              ip: params.ip,
            },
            bulkLedgerKey(bulkId, customerId),
            bulkId
          );
          done.add(customerId);
          if (!result.duplicate) creditedNow += 1;
        } catch (e) {
          if (e instanceof CustomerWalletError && e.code === 'not_found') {
            skipped += 1; // Deleted after the grant started.
          } else {
            failed += 1;
            console.error('[customer-wallet] bulk credit failed', bulkId, customerId, e);
          }
        }
      })
    );
  }

  const remaining = ids.length - done.size - skipped;
  return {
    bulk_credit_id: bulkId,
    recipient_count: ids.length,
    credited_count: done.size,
    credited_now: creditedNow,
    skipped_count: skipped,
    failed_count: failed,
    remaining_count: remaining,
    credited_amount: fromMilli(toMilli(manifest.amount) * BigInt(done.size)),
    total_amount: manifest.total_amount,
    completed: remaining === 0,
  };
}
