import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { createWalletTransaction } from './walletTransactions';
import {
  getBusinessSetting,
  getBusinessSettingFlag,
  getBusinessSettingNumber,
} from './businessSettings';
import { roundMoney } from '../vendor/walletHelpers';

type DbClient = Prisma.TransactionClient | typeof prisma;

export type ReferralDiscountResult = {
  is_valid: boolean;
  discount_amount: number;
  discount_amount_type: string;
  calculated_amount: number;
};

/**
 * Short unique share codes: GIZRA-A1B2
 */
export async function generateUniqueReferralCode(
  db: DbClient = prisma
): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const code = `GIZRA-${suffix}`;
    const exists = await db.users.findFirst({
      where: { ref_code: code },
      select: { id: true },
    });
    if (!exists) return code;
  }
  const fallback = `GIZRA-${Date.now().toString(36).toUpperCase().slice(-4)}`;
  return fallback;
}

export async function ensureUserReferralCode(
  userId: number | bigint,
  db: DbClient = prisma
): Promise<string> {
  const user = await db.users.findUnique({
    where: { id: BigInt(userId) },
    select: { id: true, ref_code: true },
  });
  if (!user) throw new Error('User not found');
  if (user.ref_code) return user.ref_code;

  const refCode = await generateUniqueReferralCode(db);
  await db.users.update({
    where: { id: user.id },
    data: { ref_code: refCode },
  });
  return refCode;
}

export type ResolveReferralCodeResult =
  | { ok: true; referrerId: number }
  | { ok: false; status: number; msg: string };

/**
 * Validate a referral code at signup. Sets nothing — caller stores ref_by.
 * Anti-fraud: program on, code exists, not self (by phone), phone not already rewarded.
 */
export async function resolveReferralCodeForSignup(params: {
  refCode: string;
  newUserPhone: string;
}): Promise<ResolveReferralCodeResult> {
  const enabled = await getBusinessSettingFlag('ref_earning_status');
  if (!enabled) {
    return { ok: false, status: 403, msg: 'Referral code is currently disabled.' };
  }

  const code = params.refCode.trim();
  if (!code) {
    return { ok: false, status: 403, msg: 'Invalid referral code.' };
  }

  const referrer = await prisma.users.findFirst({
    where: { ref_code: code },
    select: { id: true, status: true, phone: true },
  });
  if (!referrer || !referrer.status) {
    return { ok: false, status: 405, msg: 'Referral code not found.' };
  }

  const phone = String(params.newUserPhone || '').trim();
  if (phone && referrer.phone && phone === referrer.phone) {
    return { ok: false, status: 403, msg: 'You cannot use your own referral code.' };
  }

  // Phone already earned a referrer reward → code was used for this number before.
  if (phone) {
    const priorReward = await prisma.wallet_transactions.findFirst({
      where: {
        transaction_type: 'referrer',
        reference: phone,
      },
      select: { id: true },
    });
    if (priorReward) {
      return { ok: false, status: 403, msg: 'Referral code already used for this phone number.' };
    }

    const priorReferred = await prisma.users.findFirst({
      where: {
        phone,
        ref_by: { not: null },
      },
      select: { id: true },
    });
    if (priorReferred) {
      return { ok: false, status: 403, msg: 'Referral code already used for this phone number.' };
    }
  }

  return { ok: true, referrerId: Number(referrer.id) };
}

async function countPriorCustomerOrders(
  userId: number,
  db: DbClient = prisma
): Promise<number> {
  return db.orders.count({
    where: {
      user_id: userId,
      is_guest: false,
      order_status: { notIn: ['canceled', 'failed'] },
    },
  });
}

function addValidity(
  createdAt: Date | null | undefined,
  value: number,
  unit: string
): Date {
  const base = createdAt ? new Date(createdAt) : new Date();
  const end = new Date(base);
  if (unit === 'month') {
    end.setMonth(end.getMonth() + value);
  } else if (unit === 'year') {
    end.setFullYear(end.getFullYear() + value);
  } else {
    end.setDate(end.getDate() + value);
  }
  return end;
}

/**
 * Friend (referred) first-order discount — mirrors PHP getCusromerFirstOrderDiscount.
 */
export async function getCustomerFirstOrderReferralDiscount(params: {
  userId: number;
  orderSubtotal: number;
  db?: DbClient;
}): Promise<ReferralDiscountResult> {
  const empty: ReferralDiscountResult = {
    is_valid: false,
    discount_amount: 0,
    discount_amount_type: '',
    calculated_amount: 0,
  };

  const db = params.db ?? prisma;
  const user = await db.users.findUnique({
    where: { id: BigInt(params.userId) },
    select: { id: true, ref_by: true, created_at: true, order_count: true },
  });
  if (!user?.ref_by) return empty;

  const priorOrders = await countPriorCustomerOrders(params.userId, db);
  if (priorOrders > 0 || Number(user.order_count) > 0) return empty;

  const statusOn = await getBusinessSettingFlag('new_customer_discount_status');
  if (!statusOn) return empty;

  const amount = await getBusinessSettingNumber('new_customer_discount_amount', 0);
  if (amount <= 0) return empty;

  const amountType =
    (await getBusinessSetting('new_customer_discount_amount_type')) || 'amount';
  const validityValue = await getBusinessSettingNumber(
    'new_customer_discount_amount_validity',
    0
  );
  const validityType =
    (await getBusinessSetting('new_customer_discount_validity_type')) || 'day';

  if (validityValue > 0) {
    const ends = addValidity(user.created_at, validityValue, validityType);
    if (ends < new Date()) return empty;
  }

  const minPurchase = await getBusinessSettingNumber(
    'new_customer_discount_min_purchase',
    0
  );
  if (minPurchase > 0 && params.orderSubtotal < minPurchase) {
    return empty;
  }

  let calculated = 0;
  if (amountType === 'percentage') {
    calculated = roundMoney((params.orderSubtotal / 100) * amount);
  } else {
    calculated = roundMoney(Math.min(amount, params.orderSubtotal));
  }
  if (calculated <= 0) return empty;

  return {
    is_valid: true,
    discount_amount: amount,
    discount_amount_type: amountType,
    calculated_amount: calculated,
  };
}

/**
 * Credit referrer wallet once friend's first order is delivered/settled.
 * Idempotent via wallet reference = friend's phone.
 */
export async function creditReferrerOnFirstDeliveredOrder(
  tx: Prisma.TransactionClient,
  order: {
    id: bigint;
    user_id: unknown;
    is_guest: boolean | null;
  }
): Promise<boolean> {
  const userId = order.user_id != null ? Number(order.user_id) : NaN;
  if (!Number.isFinite(userId) || userId <= 0 || order.is_guest) return false;

  const enabled = await getBusinessSettingFlag('ref_earning_status');
  if (!enabled) return false;

  const rewardAmount = await getBusinessSettingNumber('ref_earning_exchange_rate', 0);
  if (rewardAmount <= 0) return false;

  const customer = await tx.users.findUnique({
    where: { id: BigInt(userId) },
    select: {
      id: true,
      ref_by: true,
      phone: true,
      f_name: true,
      l_name: true,
      order_count: true,
    },
  });
  if (!customer?.ref_by) return false;

  const priorDelivered = await tx.orders.count({
    where: {
      user_id: userId,
      is_guest: false,
      order_status: 'delivered',
      id: { not: order.id },
    },
  });
  if (priorDelivered > 0 || Number(customer.order_count) > 0) return false;

  const referrerId = Number(customer.ref_by);
  if (!Number.isFinite(referrerId) || referrerId <= 0) return false;
  if (referrerId === Number(customer.id)) return false;

  const phoneRef = String(customer.phone || '').trim() || `user:${customer.id}`;
  const alreadyPaid = await tx.wallet_transactions.findFirst({
    where: {
      transaction_type: 'referrer',
      reference: phoneRef,
    },
    select: { id: true },
  });
  if (alreadyPaid) return false;

  const referrer = await tx.users.findUnique({
    where: { id: BigInt(referrerId) },
    select: { id: true, status: true },
  });
  if (!referrer?.status) return false;

  const { ledgerIdempotencyKey } = await import('../customerWallet/constants');
  await createWalletTransaction(tx, {
    userId: referrerId,
    amount: rewardAmount,
    transactionType: 'referrer',
    reference: phoneRef,
    idempotencyKey: ledgerIdempotencyKey('credit', 'referrer', phoneRef),
    skipStatusCheck: true,
  });

  return true;
}

export async function incrementCustomerOrderCountOnDeliver(
  tx: Prisma.TransactionClient,
  userId: unknown,
  isGuest: boolean | null | undefined
): Promise<void> {
  const id = userId != null ? Number(userId) : NaN;
  if (!Number.isFinite(id) || id <= 0 || isGuest) return;
  await tx.users.update({
    where: { id: BigInt(id) },
    data: { order_count: { increment: 1 }, updated_at: new Date() },
  });
}
