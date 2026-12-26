import {
  Prisma,
  restaurant_ad_credit_reservation_status,
  restaurant_ad_credit_transaction_kind,
} from '@prisma/client';
import prisma from '../../config/database';
import {
  applyConsumeReserved,
  applyCreditGrant,
  applyReleaseReserved,
  applyReserveOne,
} from './balanceRules';
import {
  PROMO_STUDIO_CREDIT_RESERVE_AMOUNT,
  PROMO_STUDIO_TX_OPTIONS,
  freeTrialIdempotencyKey,
} from './constants';
import { PromoStudioCreditError } from './errors';
import { getPromoStudioSettings } from './settings';

type Tx = Prisma.TransactionClient;

export type AdCreditOperationResult = {
  ok: boolean;
  idempotentReplay?: boolean;
  accountId?: number;
  reservationId?: number;
  transactionId?: number;
  availableCredits?: number;
  reservedCredits?: number;
  msg?: string;
};

async function advisoryLockRestaurant(tx: Tx, restaurantId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo_studio:restaurant:${restaurantId}`}))`;
}

async function assertRestaurantExists(tx: Tx, restaurantId: number): Promise<void> {
  const row = await tx.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { id: true },
  });
  if (!row) {
    throw new PromoStudioCreditError('RESTAURANT_NOT_FOUND', 'Restaurant not found');
  }
}

async function getOrCreateAccount(tx: Tx, restaurantId: number) {
  const rid = BigInt(restaurantId);
  const existing = await tx.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: rid },
  });
  if (existing) return existing;

  const now = new Date();
  try {
    return await tx.restaurant_ad_credit_accounts.create({
      data: {
        restaurant_id: rid,
        available_credits: 0,
        reserved_credits: 0,
        free_trial_granted: false,
        created_at: now,
        updated_at: now,
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const again = await tx.restaurant_ad_credit_accounts.findUnique({
        where: { restaurant_id: rid },
      });
      if (again) return again;
    }
    throw e;
  }
}

async function findTransactionByIdempotency(tx: Tx, idempotencyKey: string) {
  return tx.restaurant_ad_credit_transactions.findUnique({
    where: { idempotency_key: idempotencyKey },
  });
}

async function appendLedger(
  tx: Tx,
  params: {
    accountId: bigint;
    restaurantId: number;
    kind: restaurant_ad_credit_transaction_kind;
    amount: number;
    availableAfter: number;
    reservedAfter: number;
    idempotencyKey: string;
    campaignReference?: string;
    reservationId?: bigint;
    createdByType?: string;
    createdById?: number;
    note?: string;
  }
) {
  const row = await tx.restaurant_ad_credit_transactions.create({
    data: {
      account_id: params.accountId,
      restaurant_id: BigInt(params.restaurantId),
      kind: params.kind,
      amount: params.amount,
      available_after: params.availableAfter,
      reserved_after: params.reservedAfter,
      idempotency_key: params.idempotencyKey,
      campaign_reference: params.campaignReference ?? null,
      reservation_id: params.reservationId ?? null,
      created_by_type: params.createdByType ?? null,
      created_by_id: params.createdById != null ? BigInt(params.createdById) : null,
      note: params.note ?? null,
      created_at: new Date(),
    },
  });
  return row;
}

function balancesFromAccount(account: {
  available_credits: number;
  reserved_credits: number;
}) {
  return { available: account.available_credits, reserved: account.reserved_credits };
}

/**
 * One-time free trial grant for a restaurant. Safe inside an open Prisma transaction.
 */
export async function grantFreeTrialInTransaction(
  tx: Tx,
  restaurantId: number,
  options?: { defaultFreeCredits?: number }
): Promise<AdCreditOperationResult> {
  await advisoryLockRestaurant(tx, restaurantId);
  await assertRestaurantExists(tx, restaurantId);

  const idempotencyKey = freeTrialIdempotencyKey(restaurantId);
  const priorTx = await findTransactionByIdempotency(tx, idempotencyKey);
  if (priorTx) {
    const account = await tx.restaurant_ad_credit_accounts.findUnique({
      where: { id: priorTx.account_id },
    });
    return {
      ok: true,
      idempotentReplay: true,
      accountId: account ? Number(account.id) : Number(priorTx.account_id),
      transactionId: Number(priorTx.id),
      availableCredits: account?.available_credits,
      reservedCredits: account?.reserved_credits,
      msg: 'Free trial already granted',
    };
  }

  let account = await getOrCreateAccount(tx, restaurantId);
  if (account.free_trial_granted) {
    return {
      ok: true,
      idempotentReplay: true,
      accountId: Number(account.id),
      availableCredits: account.available_credits,
      reservedCredits: account.reserved_credits,
      msg: 'Free trial flag already set',
    };
  }

  const defaultFreeCredits =
    options?.defaultFreeCredits ??
  (await getPromoStudioSettings()).defaultFreeCredits;

  if (defaultFreeCredits < 1) {
    throw new PromoStudioCreditError(
      'INVALID_INPUT',
      'default free credits must be at least 1'
    );
  }

  const before = balancesFromAccount(account);
  const after = applyCreditGrant(before, defaultFreeCredits);
  const now = new Date();

  account = await tx.restaurant_ad_credit_accounts.update({
    where: { id: account.id },
    data: {
      available_credits: after.available,
      reserved_credits: after.reserved,
      free_trial_granted: true,
      updated_at: now,
    },
  });

  const ledger = await appendLedger(tx, {
    accountId: account.id,
    restaurantId,
    kind: 'free_trial_grant',
    amount: defaultFreeCredits,
    availableAfter: after.available,
    reservedAfter: after.reserved,
    idempotencyKey,
    createdByType: 'system',
    note: `Promo Studio free trial (${defaultFreeCredits} credits)`,
  });

  return {
    ok: true,
    accountId: Number(account.id),
    transactionId: Number(ledger.id),
    availableCredits: account.available_credits,
    reservedCredits: account.reserved_credits,
  };
}

export async function grantFreeTrialForRestaurant(
  restaurantId: number
): Promise<AdCreditOperationResult> {
  return prisma.$transaction(
    (tx) => grantFreeTrialInTransaction(tx, restaurantId),
    PROMO_STUDIO_TX_OPTIONS
  );
}

export async function grantPackagePurchaseCredits(
  tx: Tx,
  params: {
    restaurantId: number;
    amount: number;
    idempotencyKey: string;
    isFreeTrialPackage?: boolean;
    adminId?: number;
    note?: string;
  }
): Promise<AdCreditOperationResult> {
  const { restaurantId, amount, idempotencyKey, isFreeTrialPackage, adminId, note } = params;
  if (!idempotencyKey?.trim() || idempotencyKey.length > 191) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'idempotencyKey is required');
  }
  if (!Number.isInteger(amount) || amount < 1) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'amount must be a positive integer');
  }

  await advisoryLockRestaurant(tx, restaurantId);
  await assertRestaurantExists(tx, restaurantId);

  const priorTx = await findTransactionByIdempotency(tx, idempotencyKey);
  if (priorTx) {
    const account = await tx.restaurant_ad_credit_accounts.findUnique({
      where: { id: priorTx.account_id },
    });
    return {
      ok: true,
      idempotentReplay: true,
      accountId: account ? Number(account.id) : Number(priorTx.account_id),
      transactionId: Number(priorTx.id),
      availableCredits: account?.available_credits,
      reservedCredits: account?.reserved_credits,
    };
  }

  let account = await getOrCreateAccount(tx, restaurantId);
  const before = balancesFromAccount(account);
  const after = applyCreditGrant(before, amount);
  const now = new Date();

  account = await tx.restaurant_ad_credit_accounts.update({
    where: { id: account.id },
    data: {
      available_credits: after.available,
      reserved_credits: after.reserved,
      ...(isFreeTrialPackage ? { free_trial_granted: true } : {}),
      updated_at: now,
    },
  });

  const ledger = await appendLedger(tx, {
    accountId: account.id,
    restaurantId,
    kind: 'package_purchase',
    amount,
    availableAfter: after.available,
    reservedAfter: after.reserved,
    idempotencyKey,
    createdByType: adminId != null ? 'admin' : 'vendor',
    createdById: adminId,
    note: note ?? 'Advertising package purchase',
  });

  return {
    ok: true,
    accountId: Number(account.id),
    transactionId: Number(ledger.id),
    availableCredits: account.available_credits,
    reservedCredits: account.reserved_credits,
  };
}

export async function grantManualBonusCredits(params: {
  restaurantId: number;
  amount: number;
  idempotencyKey: string;
  adminId?: number;
  note?: string;
}): Promise<AdCreditOperationResult> {
  const { restaurantId, amount, idempotencyKey, adminId, note } = params;
  if (!idempotencyKey?.trim() || idempotencyKey.length > 191) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'idempotencyKey is required');
  }
  if (!Number.isInteger(amount) || amount < 1) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'amount must be a positive integer');
  }

  return prisma.$transaction(async (tx) => {
    await advisoryLockRestaurant(tx, restaurantId);
    await assertRestaurantExists(tx, restaurantId);

    const priorTx = await findTransactionByIdempotency(tx, idempotencyKey);
    if (priorTx) {
      if (
        priorTx.kind !== 'manual_bonus' ||
        Number(priorTx.restaurant_id) !== restaurantId ||
        priorTx.amount !== amount
      ) {
        throw new PromoStudioCreditError(
          'IDEMPOTENCY_CONFLICT',
          'This request was already used for a different credit grant'
        );
      }
      const account = await tx.restaurant_ad_credit_accounts.findUnique({
        where: { id: priorTx.account_id },
      });
      return {
        ok: true,
        idempotentReplay: true,
        accountId: account ? Number(account.id) : Number(priorTx.account_id),
        transactionId: Number(priorTx.id),
        availableCredits: account?.available_credits,
        reservedCredits: account?.reserved_credits,
      };
    }

    let account = await getOrCreateAccount(tx, restaurantId);
    const before = balancesFromAccount(account);
    const after = applyCreditGrant(before, amount);
    const now = new Date();

    account = await tx.restaurant_ad_credit_accounts.update({
      where: { id: account.id },
      data: {
        available_credits: after.available,
        reserved_credits: after.reserved,
        updated_at: now,
      },
    });

    const ledger = await appendLedger(tx, {
      accountId: account.id,
      restaurantId,
      kind: 'manual_bonus',
      amount,
      availableAfter: after.available,
      reservedAfter: after.reserved,
      idempotencyKey,
      createdByType: adminId != null ? 'admin' : 'system',
      createdById: adminId,
      note: note ?? 'Manual advertising credit bonus',
    });

    return {
      ok: true,
      accountId: Number(account.id),
      transactionId: Number(ledger.id),
      availableCredits: account.available_credits,
      reservedCredits: account.reserved_credits,
    };
  }, PROMO_STUDIO_TX_OPTIONS);
}

export async function reserveAdvertisingCreditInTransaction(
  tx: Tx,
  params: {
    restaurantId: number;
    campaignReference: string;
    idempotencyKey: string;
  }
): Promise<AdCreditOperationResult> {
  const { restaurantId, campaignReference, idempotencyKey } = params;
  if (!campaignReference?.trim() || campaignReference.length > 191) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'campaignReference is required');
  }
  if (!idempotencyKey?.trim() || idempotencyKey.length > 191) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'idempotencyKey is required');
  }

  await advisoryLockRestaurant(tx, restaurantId);
  await assertRestaurantExists(tx, restaurantId);

  const existingRes = await tx.restaurant_ad_credit_reservations.findUnique({
      where: { campaign_reference: campaignReference },
    });
    if (existingRes) {
      if (existingRes.reserve_idempotency_key === idempotencyKey) {
        const account = await tx.restaurant_ad_credit_accounts.findUnique({
          where: { id: existingRes.account_id },
        });
        return {
          ok: true,
          idempotentReplay: true,
          accountId: Number(existingRes.account_id),
          reservationId: Number(existingRes.id),
          availableCredits: account?.available_credits,
          reservedCredits: account?.reserved_credits,
        };
      }
      throw new PromoStudioCreditError(
        'RESERVATION_CONFLICT',
        'campaign_reference already has a reservation'
      );
    }

    const priorTx = await findTransactionByIdempotency(tx, idempotencyKey);
    if (priorTx) {
      const reservation = priorTx.reservation_id
        ? await tx.restaurant_ad_credit_reservations.findUnique({
            where: { id: priorTx.reservation_id },
          })
        : null;
      return {
        ok: true,
        idempotentReplay: true,
        accountId: Number(priorTx.account_id),
        reservationId: reservation ? Number(reservation.id) : undefined,
        transactionId: Number(priorTx.id),
        availableCredits: priorTx.available_after,
        reservedCredits: priorTx.reserved_after,
      };
    }

    let account = await getOrCreateAccount(tx, restaurantId);
    const before = balancesFromAccount(account);
    let after;
    try {
      after = applyReserveOne(before);
    } catch {
      throw new PromoStudioCreditError('INSUFFICIENT_CREDITS', 'Not enough available credits');
    }

    const now = new Date();
    account = await tx.restaurant_ad_credit_accounts.update({
      where: { id: account.id },
      data: {
        available_credits: after.available,
        reserved_credits: after.reserved,
        updated_at: now,
      },
    });

    const reservation = await tx.restaurant_ad_credit_reservations.create({
      data: {
        account_id: account.id,
        restaurant_id: BigInt(restaurantId),
        campaign_reference: campaignReference,
        status: 'pending',
        credits_amount: PROMO_STUDIO_CREDIT_RESERVE_AMOUNT,
        reserve_idempotency_key: idempotencyKey,
        created_at: now,
        updated_at: now,
      },
    });

    const ledger = await appendLedger(tx, {
      accountId: account.id,
      restaurantId,
      kind: 'reserve',
      amount: -PROMO_STUDIO_CREDIT_RESERVE_AMOUNT,
      availableAfter: after.available,
      reservedAfter: after.reserved,
      idempotencyKey,
      campaignReference,
      reservationId: reservation.id,
      note: 'Reserved 1 advertising credit',
    });

  return {
    ok: true,
    accountId: Number(account.id),
    reservationId: Number(reservation.id),
    transactionId: Number(ledger.id),
    availableCredits: account.available_credits,
    reservedCredits: account.reserved_credits,
  };
}

export async function reserveAdvertisingCredit(params: {
  restaurantId: number;
  campaignReference: string;
  idempotencyKey: string;
}): Promise<AdCreditOperationResult> {
  return prisma.$transaction(
    (tx) => reserveAdvertisingCreditInTransaction(tx, params),
    PROMO_STUDIO_TX_OPTIONS
  );
}

export async function consumeReservedAdvertisingCredit(params: {
  restaurantId: number;
  campaignReference: string;
  idempotencyKey: string;
}): Promise<AdCreditOperationResult> {
  return prisma.$transaction(
    (tx) =>
      finalizeReservationInTransaction(tx, params, 'consume', params.idempotencyKey),
    PROMO_STUDIO_TX_OPTIONS
  );
}

export async function releaseReservedAdvertisingCredit(params: {
  restaurantId: number;
  campaignReference: string;
  idempotencyKey: string;
}): Promise<AdCreditOperationResult> {
  return prisma.$transaction(
    (tx) =>
      finalizeReservationInTransaction(tx, params, 'release', params.idempotencyKey),
    PROMO_STUDIO_TX_OPTIONS
  );
}

export async function consumeReservedAdvertisingCreditInTransaction(
  tx: Tx,
  params: {
    restaurantId: number;
    campaignReference: string;
    idempotencyKey: string;
  }
): Promise<AdCreditOperationResult> {
  return finalizeReservationInTransaction(tx, params, 'consume', params.idempotencyKey);
}

export async function releaseReservedAdvertisingCreditInTransaction(
  tx: Tx,
  params: {
    restaurantId: number;
    campaignReference: string;
    idempotencyKey: string;
  }
): Promise<AdCreditOperationResult> {
  return finalizeReservationInTransaction(tx, params, 'release', params.idempotencyKey);
}

async function finalizeReservationInTransaction(
  tx: Tx,
  params: {
    restaurantId: number;
    campaignReference: string;
    idempotencyKey: string;
  },
  action: 'consume' | 'release',
  idempotencyKey: string
): Promise<AdCreditOperationResult> {
  const { restaurantId, campaignReference } = params;
  if (!campaignReference?.trim()) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'campaignReference is required');
  }
  if (!idempotencyKey?.trim() || idempotencyKey.length > 191) {
    throw new PromoStudioCreditError('INVALID_INPUT', 'idempotencyKey is required');
  }

  await advisoryLockRestaurant(tx, restaurantId);
  await assertRestaurantExists(tx, restaurantId);

  const priorTx = await findTransactionByIdempotency(tx, idempotencyKey);
    if (priorTx) {
      const account = await tx.restaurant_ad_credit_accounts.findUnique({
        where: { id: priorTx.account_id },
      });
      return {
        ok: true,
        idempotentReplay: true,
        accountId: account ? Number(account.id) : Number(priorTx.account_id),
        reservationId: priorTx.reservation_id ? Number(priorTx.reservation_id) : undefined,
        transactionId: Number(priorTx.id),
        availableCredits: account?.available_credits,
        reservedCredits: account?.reserved_credits,
      };
    }

    const reservation = await tx.restaurant_ad_credit_reservations.findUnique({
      where: { campaign_reference: campaignReference },
    });
    if (!reservation || Number(reservation.restaurant_id) !== restaurantId) {
      throw new PromoStudioCreditError('RESERVATION_NOT_FOUND', 'Reservation not found');
    }

    if (reservation.status !== 'pending') {
      const storedKey =
        action === 'consume'
          ? reservation.consume_idempotency_key
          : reservation.release_idempotency_key;
      if (storedKey === idempotencyKey) {
        const account = await tx.restaurant_ad_credit_accounts.findUnique({
          where: { id: reservation.account_id },
        });
        return {
          ok: true,
          idempotentReplay: true,
          accountId: Number(reservation.account_id),
          reservationId: Number(reservation.id),
          availableCredits: account?.available_credits,
          reservedCredits: account?.reserved_credits,
        };
      }
      throw new PromoStudioCreditError(
        'RESERVATION_CONFLICT',
        `Reservation is ${reservation.status}`
      );
    }

    let account = await tx.restaurant_ad_credit_accounts.findUnique({
      where: { id: reservation.account_id },
    });
    if (!account) {
      throw new PromoStudioCreditError('RESERVATION_NOT_FOUND', 'Credit account missing');
    }

    const before = balancesFromAccount(account);
    const after =
      action === 'consume' ? applyConsumeReserved(before) : applyReleaseReserved(before);
    const now = new Date();

    account = await tx.restaurant_ad_credit_accounts.update({
      where: { id: account.id },
      data: {
        available_credits: after.available,
        reserved_credits: after.reserved,
        updated_at: now,
      },
    });

    const nextStatus: restaurant_ad_credit_reservation_status =
      action === 'consume' ? 'consumed' : 'released';

    const updatedRes = await tx.restaurant_ad_credit_reservations.update({
      where: { id: reservation.id },
      data: {
        status: nextStatus,
        consume_idempotency_key: action === 'consume' ? idempotencyKey : reservation.consume_idempotency_key,
        release_idempotency_key: action === 'release' ? idempotencyKey : reservation.release_idempotency_key,
        consumed_at: action === 'consume' ? now : reservation.consumed_at,
        released_at: action === 'release' ? now : reservation.released_at,
        updated_at: now,
      },
    });

    const ledger = await appendLedger(tx, {
      accountId: account.id,
      restaurantId,
      kind: action,
      amount: action === 'release' ? PROMO_STUDIO_CREDIT_RESERVE_AMOUNT : 0,
      availableAfter: after.available,
      reservedAfter: after.reserved,
      idempotencyKey,
      campaignReference,
      reservationId: updatedRes.id,
      note:
        action === 'consume'
          ? 'Consumed reserved advertising credit'
          : 'Released reserved advertising credit',
    });

  return {
    ok: true,
    accountId: Number(account.id),
    reservationId: Number(updatedRes.id),
    transactionId: Number(ledger.id),
    availableCredits: account.available_credits,
    reservedCredits: account.reserved_credits,
  };
}

/** Called after `restaurants.create` inside the same transaction. */
export async function onRestaurantCreatedGrantFreeTrial(
  tx: Tx,
  restaurantId: number
): Promise<void> {
  await grantFreeTrialInTransaction(tx, restaurantId);
}