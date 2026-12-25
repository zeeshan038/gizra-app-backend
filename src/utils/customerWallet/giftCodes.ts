import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { ledgerIdempotencyKey } from './constants';
import { customerWalletCredit } from './customerWalletService';
import { fromMilli, toMilli } from './money';

export const WALLET_TX_GIFT_CODE = 'gift_code';
const DAY_MS = 86_400_000;

type GiftCodeErrorCode =
  | 'invalid_code'
  | 'already_redeemed'
  | 'usage_limit_reached'
  | 'code_expired'
  | 'not_eligible'
  | 'too_many_attempts'
  | 'code_exists'
  | 'invalid_customers'
  | 'invalid_zone';

export class GiftCodeError extends Error {
  constructor(
    readonly code: GiftCodeErrorCode,
    readonly httpStatus: number,
    message: string
  ) {
    super(message);
    this.name = 'GiftCodeError';
  }
}

/** Slows down guessing: failed tries per customer, per server process. */
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 10 * 60_000;
const failures = new Map<number, { count: number; resetAt: number }>();

function assertNotGuessing(userId: number): void {
  const now = Date.now();
  const entry = failures.get(userId);
  if (entry && entry.resetAt <= now) failures.delete(userId);
  else if (entry && entry.count >= MAX_FAILURES) {
    throw new GiftCodeError('too_many_attempts', 429, 'Too many attempts. Try again later.');
  }
}

function countFailure(userId: number): void {
  const now = Date.now();
  if (failures.size > 10_000) {
    for (const [id, f] of failures) if (f.resetAt <= now) failures.delete(id);
  }
  const entry = failures.get(userId);
  if (entry) entry.count += 1;
  else failures.set(userId, { count: 1, resetAt: now + FAILURE_WINDOW_MS });
}

/** Redeems a code once per customer. `code` must already be trimmed and upper-case. */
export async function redeemGiftCode(userId: number, code: string) {
  assertNotGuessing(userId);
  try {
    return await prisma.$transaction(
      async (tx) => {
        // Serializes redemptions of this code, so the limit cannot be exceeded.
        await tx.$executeRaw`SELECT id FROM wallet_gift_codes WHERE code = ${code} FOR UPDATE`;
        const gift = await tx.wallet_gift_codes.findUnique({ where: { code } });
        if (!gift || !gift.status) {
          throw new GiftCodeError('invalid_code', 404, 'This gift code is not valid');
        }

        const mine = { gift_code_id: gift.id, user_id: BigInt(userId) };
        const redeemed = await tx.wallet_gift_code_redemptions.findUnique({
          where: { gift_code_id_user_id: mine },
          select: { id: true },
        });
        if (redeemed) {
          throw new GiftCodeError('already_redeemed', 409, 'You already redeemed this gift code');
        }
        const now = new Date();
        if (gift.expires_at && gift.expires_at <= now) {
          throw new GiftCodeError('code_expired', 403, 'This gift code has expired');
        }

        const user = await tx.users.findUnique({
          where: { id: BigInt(userId) },
          select: { status: true, zone_id: true },
        });
        const inZone =
          gift.zone_id == null ||
          (user?.zone_id != null && Number(user.zone_id) === Number(gift.zone_id));
        const invited =
          !gift.restricted ||
          (await tx.wallet_gift_code_customers.findUnique({
            where: { gift_code_id_user_id: mine },
          })) != null;
        if (!user?.status || !inZone || !invited) {
          throw new GiftCodeError(
            'not_eligible',
            403,
            'This gift code is not available for your account'
          );
        }

        const used = await tx.wallet_gift_code_redemptions.count({
          where: { gift_code_id: gift.id },
        });
        if (used >= gift.usage_limit) {
          throw new GiftCodeError('usage_limit_reached', 409, 'This gift code has been fully used');
        }

        const expiresAt = gift.credit_valid_days
          ? new Date(now.getTime() + gift.credit_valid_days * DAY_MS)
          : null;
        const ledger = await customerWalletCredit(tx, {
          userId,
          amountMilli: toMilli(gift.credit_amount),
          transactionType: WALLET_TX_GIFT_CODE,
          reference: gift.code,
          description: 'Gift code',
          expiresAt,
          idempotencyKey: ledgerIdempotencyKey(
            'credit',
            WALLET_TX_GIFT_CODE,
            `${gift.id}:${userId}`
          ),
        });
        await tx.wallet_gift_code_redemptions.create({
          data: {
            ...mine,
            amount: gift.credit_amount,
            credit_expires_at: expiresAt,
            wallet_transaction_id: ledger.id,
          },
        });
        return {
          amount: Number(gift.credit_amount),
          credit_expires_at: expiresAt,
          wallet_balance: Number(ledger.balance),
          transaction_id: ledger.transaction_id,
        };
      },
      { maxWait: 10_000, timeout: 15_000 }
    );
  } catch (e) {
    if (e instanceof GiftCodeError && e.code === 'invalid_code') countFailure(userId);
    throw e;
  }
}

// --- Admin ---

type Db = Prisma.TransactionClient;

async function writeGiftCodeLog(
  db: Db,
  admin: { id: number; ip?: string | null },
  giftCodeId: bigint,
  action: 'gift_code_create' | 'gift_code_status',
  details: string,
  state: object
) {
  const now = new Date();
  await db.logs.create({
    data: {
      logable_id: admin.id,
      logable_type: 'App\\Models\\Admin',
      action_type: action,
      model: 'wallet_gift_codes',
      model_id: giftCodeId.toString(),
      action_details: details.slice(0, 255),
      ip_address: admin.ip ?? null,
      after_state: JSON.stringify(state),
      created_at: now,
      updated_at: now,
    },
  });
}

export async function createGiftCode(
  admin: { id: number; ip?: string | null },
  input: {
    code: string;
    description?: string | null;
    credit_amount: number;
    credit_valid_days?: number | null;
    expires_at?: Date | null;
    usage_limit: number;
    zone_id?: number | null;
    customer_ids?: number[] | null;
  }
): Promise<{ id: string; code: string }> {
  const customerIds = [...new Set(input.customer_ids ?? [])].map((id) => BigInt(id));
  if (input.expires_at && input.expires_at.getTime() <= Date.now()) {
    throw new GiftCodeError('code_expired', 400, 'Code expiry must be in the future');
  }
  try {
    return await prisma.$transaction(async (tx) => {
      if (input.zone_id != null) {
        const zones = await tx.zones.count({ where: { id: BigInt(input.zone_id) } });
        if (!zones) throw new GiftCodeError('invalid_zone', 400, 'Zone not found');
      }
      if (customerIds.length) {
        const found = await tx.users.count({ where: { id: { in: customerIds } } });
        if (found !== customerIds.length) {
          throw new GiftCodeError('invalid_customers', 400, 'Some customers do not exist');
        }
      }
      const row = await tx.wallet_gift_codes.create({
        data: {
          code: input.code,
          description: input.description || null,
          credit_amount: input.credit_amount,
          credit_valid_days: input.credit_valid_days ?? null,
          expires_at: input.expires_at ?? null,
          usage_limit: input.usage_limit,
          zone_id: input.zone_id ?? null,
          restricted: customerIds.length > 0,
          created_by_admin_id: admin.id,
          customers: { create: customerIds.map((user_id) => ({ user_id })) },
        },
      });
      await writeGiftCodeLog(
        tx,
        admin,
        row.id,
        'gift_code_create',
        `Created gift code ${row.code}: ${input.credit_amount} x ${input.usage_limit}`,
        input
      );
      return { id: row.id.toString(), code: row.code };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new GiftCodeError('code_exists', 409, 'This code already exists');
    }
    throw e;
  }
}

export async function setGiftCodeStatus(
  admin: { id: number; ip?: string | null },
  id: bigint,
  status: boolean
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // Waits for running redemptions, so none finishes after the code is reported disabled.
    const { count } = await tx.wallet_gift_codes.updateMany({
      where: { id },
      data: { status, updated_at: new Date() },
    });
    if (!count) return false;
    await writeGiftCodeLog(
      tx,
      admin,
      id,
      'gift_code_status',
      `${status ? 'Enabled' : 'Disabled'} gift code ${id}`,
      { status }
    );
    return true;
  });
}

type GiftCodeRow = Prisma.wallet_gift_codesGetPayload<object>;

/** Adds usage totals, zone and admin names. */
async function present(rows: GiftCodeRow[]) {
  const ids = rows.map((r) => r.id);
  const unique = (values: unknown[]) =>
    [...new Set(values.filter((v) => v != null).map((v) => BigInt(Number(v))))];
  const [totals, eligible, zones, admins] = await Promise.all([
    prisma.wallet_gift_code_redemptions.groupBy({
      by: ['gift_code_id'],
      where: { gift_code_id: { in: ids } },
      _count: { id: true },
      _sum: { amount: true },
    }),
    prisma.wallet_gift_code_customers.groupBy({
      by: ['gift_code_id'],
      where: { gift_code_id: { in: ids } },
      _count: { user_id: true },
    }),
    prisma.zones.findMany({
      where: { id: { in: unique(rows.map((r) => r.zone_id)) } },
      select: { id: true, name: true },
    }),
    prisma.admins.findMany({
      where: { id: { in: unique(rows.map((r) => r.created_by_admin_id)) } },
      select: { id: true, f_name: true, l_name: true },
    }),
  ]);
  const now = new Date();
  return rows.map((r) => {
    const total = totals.find((t) => t.gift_code_id === r.id);
    const admin = admins.find((a) => Number(a.id) === Number(r.created_by_admin_id));
    const redemptionCount = total?._count.id ?? 0;
    return {
      id: r.id.toString(),
      code: r.code,
      description: r.description,
      credit_amount: Number(r.credit_amount),
      credit_valid_days: r.credit_valid_days,
      expires_at: r.expires_at,
      usage_limit: r.usage_limit,
      zone_id: r.zone_id != null ? Number(r.zone_id) : null,
      zone_name: zones.find((z) => Number(z.id) === Number(r.zone_id))?.name ?? null,
      eligible_customer_count: r.restricted
        ? eligible.find((e) => e.gift_code_id === r.id)?._count.user_id ?? 0
        : null,
      status: r.status,
      state: !r.status
        ? 'disabled'
        : r.expires_at && r.expires_at <= now
          ? 'expired'
          : redemptionCount >= r.usage_limit
            ? 'used_up'
            : 'active',
      redemption_count: redemptionCount,
      total_credited: fromMilli(toMilli(total?._sum.amount ?? 0)),
      created_by_admin:
        [admin?.f_name, admin?.l_name].filter(Boolean).join(' ') ||
        `Admin #${Number(r.created_by_admin_id)}`,
      created_at: r.created_at,
    };
  });
}

export async function listGiftCodes(query: {
  search?: string;
  status?: 'enabled' | 'disabled';
  page: number;
  limit: number;
}) {
  const where: Prisma.wallet_gift_codesWhereInput = {
    ...(query.status ? { status: query.status === 'enabled' } : {}),
    ...(query.search
      ? {
          OR: [
            { code: { contains: query.search, mode: 'insensitive' } },
            { description: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [total, rows, credited] = await Promise.all([
    prisma.wallet_gift_codes.count({ where }),
    prisma.wallet_gift_codes.findMany({
      where,
      orderBy: { id: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.wallet_gift_code_redemptions.aggregate({
      where: { gift_code: where },
      _count: { id: true },
      _sum: { amount: true },
    }),
  ]);
  return {
    summary: {
      code_count: total,
      redemption_count: credited._count.id,
      total_credited: fromMilli(toMilli(credited._sum.amount ?? 0)),
    },
    data: await present(rows),
    total,
    page: query.page,
    limit: query.limit,
  };
}

async function customersById(ids: bigint[]) {
  const users = await prisma.users.findMany({
    where: { id: { in: ids } },
    select: { id: true, f_name: true, l_name: true, phone: true },
  });
  const map = new Map(users.map((u) => [u.id, u]));
  return (id: bigint) => {
    const u = map.get(id);
    return {
      customer_id: Number(id),
      customer: [u?.f_name, u?.l_name].filter(Boolean).join(' ') || `Customer #${id}`,
      phone: u?.phone ?? null,
    };
  };
}

export async function getGiftCode(id: bigint) {
  const row = await prisma.wallet_gift_codes.findUnique({
    where: { id },
    include: { customers: { orderBy: { user_id: 'asc' } } },
  });
  if (!row) return null;
  const { customers, ...code } = row;
  const nameOf = await customersById(customers.map((c) => c.user_id));
  const [presented] = await present([code]);
  return { ...presented, eligible_customers: customers.map((c) => nameOf(c.user_id)) };
}

export async function listGiftCodeRedemptions(id: bigint, page: number, limit: number) {
  const where = { gift_code_id: id };
  const [total, rows] = await Promise.all([
    prisma.wallet_gift_code_redemptions.count({ where }),
    prisma.wallet_gift_code_redemptions.findMany({
      where,
      orderBy: { id: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  const nameOf = await customersById(rows.map((r) => r.user_id));
  return {
    data: rows.map((r) => ({
      id: r.id.toString(),
      ...nameOf(r.user_id),
      amount: Number(r.amount),
      credit_expires_at: r.credit_expires_at,
      wallet_transaction_id: r.wallet_transaction_id.toString(),
      created_at: r.created_at,
    })),
    total,
    page,
    limit,
  };
}
