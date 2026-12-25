import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { addFundBonusIdempotencyKey, addFundIdempotencyKey, ledgerIdempotencyKey } from '../customerWallet/constants';
import {
  customerWalletCredit,
  customerWalletDebit,
  isPrismaRootClient,
  toMilli,
} from '../customerWallet/customerWalletService';
import { getBusinessSettingFlag, getBusinessSettingNumber } from './businessSettings';
import { calculateWalletBonus } from './walletBonus';

type DbClient = Prisma.TransactionClient | typeof prisma;

const WALLET_CREDIT_TYPES = new Set([
  'add_fund_by_admin',
  'add_fund',
  'order_refund',
  'loyalty_point',
  'referrer',
  'CashBack',
]);

export function formatWalletTransaction(row: {
  id: bigint;
  user_id: unknown;
  transaction_id: string;
  credit: unknown;
  debit: unknown;
  admin_bonus: unknown;
  balance: unknown;
  transaction_type: string | null;
  reference: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}) {
  return {
    id: row.id.toString(),
    user_id: row.user_id != null ? String(row.user_id) : null,
    transaction_id: row.transaction_id,
    credit: Number(row.credit),
    debit: Number(row.debit),
    admin_bonus: Number(row.admin_bonus),
    balance: Number(row.balance),
    transaction_type: row.transaction_type,
    reference: row.reference,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function formatLoyaltyTransaction(row: {
  id: bigint;
  user_id: unknown;
  transaction_id: string;
  credit: unknown;
  debit: unknown;
  balance: unknown;
  transaction_type: string | null;
  reference: string | null;
  created_at: Date | null;
  updated_at: Date | null;
}) {
  return {
    id: row.id.toString(),
    user_id: row.user_id != null ? String(row.user_id) : null,
    transaction_id: row.transaction_id,
    credit: Number(row.credit),
    debit: Number(row.debit),
    balance: Number(row.balance),
    transaction_type: row.transaction_type,
    reference: row.reference,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export { calculateWalletBonus } from './walletBonus';

export type CreateWalletTransactionParams = {
  userId: number;
  amount: number;
  transactionType: string;
  reference?: string | number | null;
  skipStatusCheck?: boolean;
  idempotencyKey?: string;
  walletPaymentId?: number | string;
  expiresAt?: Date | null;
};

function resolveIdempotencyKey(params: CreateWalletTransactionParams): string {
  if (params.idempotencyKey?.trim()) return params.idempotencyKey.trim();
  const ref = params.reference != null ? String(params.reference) : '';
  if (params.transactionType === 'add_fund' && params.walletPaymentId != null) {
    return addFundIdempotencyKey(params.walletPaymentId);
  }
  if (WALLET_CREDIT_TYPES.has(params.transactionType)) {
    return ledgerIdempotencyKey('credit', params.transactionType, ref || String(params.userId));
  }
  return ledgerIdempotencyKey('debit', params.transactionType, ref || String(params.userId));
}

async function runWalletMutation(
  tx: Prisma.TransactionClient,
  params: CreateWalletTransactionParams
) {
  let amount = params.amount;
  let adminBonus = 0;

  if (params.transactionType === 'add_fund') {
    adminBonus = await calculateWalletBonus(amount);
  } else if (params.transactionType === 'loyalty_point') {
    const rate = await getBusinessSettingNumber('loyalty_point_exchange_rate', 1);
    amount = rate > 0 ? Math.floor(params.amount / rate) : 0;
  }

  const idempotencyKey = resolveIdempotencyKey(params);
  const amountMilli = toMilli(amount);
  const adminBonusMilli = toMilli(adminBonus);

  if (WALLET_CREDIT_TYPES.has(params.transactionType)) {
    return customerWalletCredit(tx, {
      userId: params.userId,
      amountMilli,
      adminBonusMilli: params.transactionType === 'add_fund' ? adminBonusMilli : 0n,
      adminBonusIdempotencyKey:
        params.transactionType === 'add_fund' && params.walletPaymentId != null && adminBonus > 0
          ? addFundBonusIdempotencyKey(params.walletPaymentId)
          : undefined,
      transactionType: params.transactionType,
      reference: params.reference,
      idempotencyKey,
      expiresAt: params.expiresAt,
      restoreFromOrderId:
        params.transactionType === 'order_refund' && params.reference != null
          ? Number(params.reference)
          : undefined,
    });
  }

  if (params.transactionType === 'order_place' || params.transactionType === 'partial_payment') {
    return customerWalletDebit(tx, {
      userId: params.userId,
      amountMilli,
      transactionType: params.transactionType,
      reference: params.reference,
      idempotencyKey,
    });
  }

  throw new Error(`Unsupported wallet transaction type: ${params.transactionType}`);
}

/** PHP CustomerLogic::create_wallet_transaction — customer rows only (delivery_man_id unset). */
export async function createWalletTransaction(
  db: DbClient,
  params: CreateWalletTransactionParams
) {
  if (!params.skipStatusCheck && !(await getBusinessSettingFlag('wallet_status'))) {
    return null;
  }

  const user = await db.users.findUnique({
    where: { id: BigInt(params.userId) },
    select: { id: true },
  });
  if (!user) throw new Error('Customer not found');

  if (isPrismaRootClient(db)) {
    return prisma.$transaction((tx) => runWalletMutation(tx, params));
  }
  return runWalletMutation(db as Prisma.TransactionClient, params);
}

/** PHP CustomerLogic::create_loyalty_point_transaction */
export async function createLoyaltyPointTransaction(
  db: DbClient,
  params: {
    userId: number;
    amount: number;
    transactionType: string;
    reference?: string | number | null;
  }
) {
  if (!(await getBusinessSettingFlag('loyalty_point_status'))) {
    return null;
  }

  const user = await db.users.findUnique({
    where: { id: BigInt(params.userId) },
    select: { id: true, loyalty_point: true },
  });
  if (!user) throw new Error('Customer not found');

  let credit = 0;
  let debit = 0;
  if (params.transactionType === 'order_place') {
    const purchasePoint = await getBusinessSettingNumber(
      'loyalty_point_item_purchase_point',
      0
    );
    credit = Math.floor((params.amount * purchasePoint) / 100);
  } else if (params.transactionType === 'point_to_wallet') {
    debit = params.amount;
  }

  const nextBalance = Number(user.loyalty_point) + credit - debit;
  const now = new Date();
  const { randomUUID } = await import('crypto');

  const row = await db.loyalty_point_transactions.create({
    data: {
      user_id: params.userId,
      transaction_id: randomUUID(),
      credit,
      debit,
      balance: nextBalance,
      transaction_type: params.transactionType,
      reference: params.reference != null ? String(params.reference) : null,
      created_at: now,
      updated_at: now,
    },
  });

  await db.users.update({
    where: { id: user.id },
    data: { loyalty_point: nextBalance, updated_at: now },
  });

  return row;
}

export const WALLET_TX_TYPE_FILTERS: Record<string, string[]> = {
  order: ['order_place', 'order_refund', 'partial_payment', 'credit_expired'],
  loyalty_point: ['loyalty_point'],
  add_fund: ['add_fund'],
  referrer: ['referrer'],
  CashBack: ['CashBack'],
  gift_code: ['gift_code'],
};