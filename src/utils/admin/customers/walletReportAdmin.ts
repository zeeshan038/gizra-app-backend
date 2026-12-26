import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { ADMIN_CREDIT_LOG_MODEL } from '../../customerWallet/adminCredit';
import {
  WALLET_TX_ADMIN_CREDIT,
  WALLET_TX_ADMIN_DEBIT,
  WALLET_TX_CREDIT_EXPIRED,
  WALLET_TX_PROMO_CREDIT,
} from '../../customerWallet/constants';
import { fromMilli, toMilli } from '../../customerWallet/money';
import { formatWalletTransaction } from '../../consumer/walletTransactions';

function dateRange(from?: string, to?: string) {
  if (!from || !to) return undefined;
  return {
    gte: new Date(`${from}T00:00:00.000Z`),
    lte: new Date(`${to}T23:59:59.999Z`),
  };
}

function buildWhere(query: {
  from?: string;
  to?: string;
  transaction_type?: string;
  customer_id?: number;
}) {
  const and: Prisma.wallet_transactionsWhereInput[] = [{ delivery_man_id: null }];
  const range = dateRange(query.from, query.to);
  if (range) and.push({ created_at: range });
  if (query.transaction_type?.trim()) {
    and.push({ transaction_type: query.transaction_type.trim() });
  }
  if (query.customer_id) and.push({ user_id: query.customer_id });
  return { AND: and };
}

async function attachUsers(rows: { user_id: unknown }[]) {
  const ids = [...new Set(rows.map((r) => (r.user_id != null ? Number(r.user_id) : null)).filter(Boolean))] as number[];
  const users =
    ids.length > 0
      ? await prisma.users.findMany({
          where: { id: { in: ids.map((id) => BigInt(id)) } },
          select: { id: true, f_name: true, l_name: true, phone: true },
        })
      : [];
  const map = new Map(
    users.map((u) => [
      Number(u.id),
      [u.f_name, u.l_name].filter(Boolean).join(' ') || `User #${u.id}`,
    ])
  );
  return map;
}

const ADMIN_TX_TYPES = new Set<string | null>([
  WALLET_TX_ADMIN_CREDIT,
  WALLET_TX_PROMO_CREDIT,
  WALLET_TX_ADMIN_DEBIT,
]);

function parseState(raw: string | null): { reason?: string; expires_at?: string } {
  try {
    return JSON.parse(raw ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/** Who made each manual credit or debit, and why (recorded in `logs`). */
async function attachAudit(rows: { id: bigint; transaction_type: string | null }[]) {
  const ids = rows.filter((r) => ADMIN_TX_TYPES.has(r.transaction_type)).map((r) => Number(r.id));
  if (!ids.length) return new Map();
  const logs = await prisma.logs.findMany({
    where: {
      model: ADMIN_CREDIT_LOG_MODEL,
      action_type: { in: ['wallet_credit', 'wallet_debit'] },
      model_id: { in: ids },
    },
    select: { model_id: true, logable_id: true, after_state: true },
  });
  const admins = await prisma.admins.findMany({
    where: { id: { in: [...new Set(logs.map((l) => BigInt(Number(l.logable_id))))] } },
    select: { id: true, f_name: true, l_name: true },
  });
  const names = new Map(
    admins.map((a) => [Number(a.id), [a.f_name, a.l_name].filter(Boolean).join(' ') || null])
  );
  return new Map(
    logs.map((l) => {
      const state = parseState(l.after_state);
      const adminId = Number(l.logable_id);
      return [
        Number(l.model_id),
        {
          created_by_admin_id: adminId,
          created_by_admin: names.get(adminId) ?? null,
          reason: state.reason ?? null,
          expires_at: state.expires_at ?? null,
        },
      ];
    })
  );
}

const NO_AUDIT = {
  created_by_admin_id: null,
  created_by_admin: null,
  reason: null,
  expires_at: null,
};

export async function walletReportAdmin(query: {
  from?: string;
  to?: string;
  transaction_type?: string;
  customer_id?: number;
  page?: number;
  limit?: number;
}) {
  const where = buildWhere(query);
  const page = query.page ?? 1;
  const limit = query.limit ?? 25;

  const [agg, expired, total, rows] = await Promise.all([
    prisma.wallet_transactions.aggregate({
      where,
      _sum: { credit: true, debit: true, admin_bonus: true },
    }),
    prisma.wallet_transactions.aggregate({
      where: { AND: [where, { transaction_type: WALLET_TX_CREDIT_EXPIRED }] },
      _sum: { debit: true },
    }),
    prisma.wallet_transactions.count({ where }),
    prisma.wallet_transactions.findMany({
      where,
      orderBy: { created_at: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const [userMap, auditMap] = await Promise.all([attachUsers(rows), attachAudit(rows)]);
  const data = rows.map((r) => {
    const uid = r.user_id != null ? Number(r.user_id) : null;
    return {
      ...formatWalletTransaction(r),
      customer: uid ? userMap.get(uid) ?? null : null,
      ...(auditMap.get(Number(r.id)) ?? NO_AUDIT),
    };
  });

  // Bonuses are stored beside `credit` but add to the balance. Milli-units avoid float drift.
  const bonus = toMilli(agg._sum.admin_bonus ?? 0);
  const totalCredit = toMilli(agg._sum.credit ?? 0) + bonus;
  const totalDebit = toMilli(agg._sum.debit ?? 0);

  return {
    summary: {
      /** Includes `total_bonus`. */
      total_credit: fromMilli(totalCredit),
      total_bonus: fromMilli(bonus),
      /** Includes `total_expired`. */
      total_debit: fromMilli(totalDebit),
      total_expired: fromMilli(toMilli(expired._sum.debit ?? 0)),
      balance: fromMilli(totalCredit - totalDebit),
    },
    data,
    total,
    page,
    limit,
  };
}
