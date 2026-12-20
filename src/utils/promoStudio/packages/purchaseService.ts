import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { upsertBusinessSettings } from '../../admin/businessSetup/store';
import { clearBusinessSettingsCache } from '../../consumer/businessSettings';
import { grantPackagePurchaseCredits } from '../adCreditService';
import {
  PROMO_STUDIO_BUSINESS_SETTING_PURCHASE_REQUIRES_APPROVAL,
  PROMO_STUDIO_BUSINESS_SETTING_VAT_RATE_BPS,
  PROMO_STUDIO_TX_OPTIONS,
  packagePurchaseGrantIdempotencyKey,
} from '../constants';
import { PromoStudioCampaignError } from '../errors';
import { purchaseTotals } from '../money';
import { getPromoStudioPackageSettings } from '../settings';
import { getPackageBySlug } from './catalog';

type Tx = Prisma.TransactionClient;

function serializePurchase(row: {
  id: bigint;
  restaurant_id: bigint;
  package_id: bigint;
  status: string;
  package_slug: string;
  package_name: string;
  credits: number;
  net_price_agorot: number;
  vat_rate_bps: number;
  vat_amount_agorot: number;
  total_agorot: number;
  remaining_deduction_agorot: number;
  settlement_consent_at: Date;
  approved_at: Date | null;
  rejected_at: Date | null;
  rejection_reason: string | null;
  created_at: Date;
}) {
  return {
    id: Number(row.id),
    restaurant_id: Number(row.restaurant_id),
    package_id: Number(row.package_id),
    status: row.status,
    package_slug: row.package_slug,
    package_name: row.package_name,
    credits: row.credits,
    net_price_agorot: row.net_price_agorot,
    vat_rate_bps: row.vat_rate_bps,
    vat_amount_agorot: row.vat_amount_agorot,
    total_agorot: row.total_agorot,
    remaining_deduction_agorot: row.remaining_deduction_agorot,
    settlement_consent_at: row.settlement_consent_at,
    approved_at: row.approved_at,
    rejected_at: row.rejected_at,
    rejection_reason: row.rejection_reason,
    created_at: row.created_at,
  };
}

async function assertFreeTrialEligible(tx: Tx, restaurantId: number) {
  const account = await tx.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: BigInt(restaurantId) },
  });
  if (account?.free_trial_granted) {
    throw new PromoStudioCampaignError('CONFLICT', 'Free trial already claimed');
  }
  const prior = await tx.promo_studio_package_purchases.findFirst({
    where: {
      restaurant_id: BigInt(restaurantId),
      package_slug: 'free_trial',
      status: { in: ['pending_approval', 'approved'] },
    },
  });
  if (prior) {
    throw new PromoStudioCampaignError('CONFLICT', 'Free trial purchase already exists');
  }
}

async function approvePurchaseInTransaction(
  tx: Tx,
  purchaseId: number,
  adminId?: number
) {
  const purchase = await tx.promo_studio_package_purchases.findUnique({
    where: { id: BigInt(purchaseId) },
  });
  if (!purchase) throw new PromoStudioCampaignError('NOT_FOUND', 'Purchase not found');
  if (purchase.status === 'approved') return purchase;
  if (purchase.status !== 'pending_approval') {
    throw new PromoStudioCampaignError('INVALID_STATUS', 'Purchase is not pending approval');
  }

  const grantKey =
    purchase.credit_grant_idempotency_key ??
    packagePurchaseGrantIdempotencyKey(purchase.id);
  const now = new Date();

  if (purchase.package_slug === 'free_trial') {
    await assertFreeTrialEligible(tx, Number(purchase.restaurant_id));
  }

  const updated = await tx.promo_studio_package_purchases.update({
    where: { id: purchase.id },
    data: {
      status: 'approved',
      approved_at: now,
      approved_by_admin_id: adminId != null ? BigInt(adminId) : null,
      remaining_deduction_agorot: purchase.total_agorot,
      credit_grant_idempotency_key: grantKey,
      updated_at: now,
    },
  });

  await grantPackagePurchaseCredits(tx, {
    restaurantId: Number(purchase.restaurant_id),
    amount: purchase.credits,
    idempotencyKey: grantKey,
    isFreeTrialPackage: purchase.package_slug === 'free_trial',
    note: `Package: ${purchase.package_name} (${purchase.credits} credits)`,
    adminId,
  });

  return updated;
}

export async function createPackagePurchase(params: {
  restaurantId: number;
  packageSlug: string;
  idempotencyKey: string;
  settlementConsentAt: Date;
}) {
  if (!params.settlementConsentAt) {
    throw new PromoStudioCampaignError('INVALID_INPUT', 'Settlement consent is required');
  }
  if (!params.idempotencyKey?.trim() || params.idempotencyKey.length > 191) {
    throw new PromoStudioCampaignError('INVALID_INPUT', 'idempotency_key is required');
  }

  const pkg = await getPackageBySlug(params.packageSlug);
  if (!pkg?.is_active) {
    throw new PromoStudioCampaignError('NOT_FOUND', 'Package not found or inactive');
  }

  const { vatRateBps, purchaseRequiresApproval } = await getPromoStudioPackageSettings();
  const totals = purchaseTotals(pkg.net_price_agorot, vatRateBps);
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    const existing = await tx.promo_studio_package_purchases.findUnique({
      where: { idempotency_key: params.idempotencyKey },
    });
    if (existing) return serializePurchase(existing);

    if (pkg.is_free_trial) {
      await assertFreeTrialEligible(tx, params.restaurantId);
    }

    const row = await tx.promo_studio_package_purchases.create({
      data: {
        restaurant_id: BigInt(params.restaurantId),
        package_id: pkg.id,
        idempotency_key: params.idempotencyKey,
        status: 'pending_approval',
        package_slug: pkg.slug,
        package_name: pkg.name,
        credits: pkg.credits,
        net_price_agorot: totals.net_price_agorot,
        vat_rate_bps: totals.vat_rate_bps,
        vat_amount_agorot: totals.vat_amount_agorot,
        total_agorot: totals.total_agorot,
        remaining_deduction_agorot: 0,
        settlement_consent_at: params.settlementConsentAt,
        created_at: now,
        updated_at: now,
      },
    });

    const finalRow = purchaseRequiresApproval
      ? row
      : await approvePurchaseInTransaction(tx, Number(row.id));

    return serializePurchase(finalRow);
  }, PROMO_STUDIO_TX_OPTIONS);
}

export async function approvePackagePurchase(purchaseId: number, adminId: number) {
  return prisma.$transaction(async (tx) => {
    const row = await approvePurchaseInTransaction(tx, purchaseId, adminId);
    return serializePurchase(row);
  }, PROMO_STUDIO_TX_OPTIONS);
}

export async function rejectPackagePurchase(params: {
  purchaseId: number;
  adminId: number;
  reason: string;
}) {
  const existing = await prisma.promo_studio_package_purchases.findUnique({
    where: { id: BigInt(params.purchaseId) },
  });
  if (!existing) throw new PromoStudioCampaignError('NOT_FOUND', 'Purchase not found');
  if (existing.status !== 'pending_approval') {
    throw new PromoStudioCampaignError('INVALID_STATUS', 'Only pending purchases can be rejected');
  }
  const now = new Date();
  const row = await prisma.promo_studio_package_purchases.update({
    where: { id: existing.id },
    data: {
      status: 'rejected',
      rejected_at: now,
      rejection_reason: params.reason,
      approved_by_admin_id: BigInt(params.adminId),
      remaining_deduction_agorot: 0,
      updated_at: now,
    },
  });
  return serializePurchase(row);
}

export async function listRestaurantPurchases(restaurantId: number, page = 1, limit = 25) {
  const skip = (Math.max(page, 1) - 1) * limit;
  const where = { restaurant_id: BigInt(restaurantId) };
  const [total, rows] = await Promise.all([
    prisma.promo_studio_package_purchases.count({ where }),
    prisma.promo_studio_package_purchases.findMany({
      where,
      orderBy: { id: 'desc' },
      skip,
      take: limit,
    }),
  ]);
  return { total, page, limit, purchases: rows.map(serializePurchase) };
}

export async function listPendingPurchasesAdmin(page = 1, limit = 25) {
  const skip = (Math.max(page, 1) - 1) * limit;
  const where = { status: 'pending_approval' as const };
  const [total, rows] = await Promise.all([
    prisma.promo_studio_package_purchases.count({ where }),
    prisma.promo_studio_package_purchases.findMany({
      where,
      orderBy: { id: 'asc' },
      skip,
      take: limit,
    }),
  ]);
  return { total, page, limit, purchases: rows.map(serializePurchase) };
}

export async function getRestaurantOutstandingAgorot(restaurantId: number): Promise<number> {
  const agg = await prisma.promo_studio_package_purchases.aggregate({
    where: {
      restaurant_id: BigInt(restaurantId),
      status: 'approved',
      remaining_deduction_agorot: { gt: 0 },
    },
    _sum: { remaining_deduction_agorot: true },
  });
  return Number(agg._sum.remaining_deduction_agorot ?? 0);
}

export async function adminGrantPackagePurchase(params: {
  restaurantId: number;
  packageSlug: string;
  idempotencyKey: string;
  adminId: number;
  waiveSettlementDeduction?: boolean;
}) {
  const pkg = await getPackageBySlug(params.packageSlug);
  if (!pkg?.is_active) {
    throw new PromoStudioCampaignError('NOT_FOUND', 'Package not found or inactive');
  }
  const { vatRateBps } = await getPromoStudioPackageSettings();
  const totals = purchaseTotals(
    params.waiveSettlementDeduction ? 0 : pkg.net_price_agorot,
    params.waiveSettlementDeduction ? 0 : vatRateBps
  );
  const now = new Date();

  return prisma.$transaction(async (tx) => {
    const existing = await tx.promo_studio_package_purchases.findUnique({
      where: { idempotency_key: params.idempotencyKey },
    });
    if (existing) return serializePurchase(existing);

    if (pkg.is_free_trial) {
      await assertFreeTrialEligible(tx, params.restaurantId);
    }

    const row = await tx.promo_studio_package_purchases.create({
      data: {
        restaurant_id: BigInt(params.restaurantId),
        package_id: pkg.id,
        idempotency_key: params.idempotencyKey,
        status: 'pending_approval',
        package_slug: pkg.slug,
        package_name: pkg.name,
        credits: pkg.credits,
        net_price_agorot: totals.net_price_agorot,
        vat_rate_bps: totals.vat_rate_bps,
        vat_amount_agorot: totals.vat_amount_agorot,
        total_agorot: totals.total_agorot,
        remaining_deduction_agorot: 0,
        settlement_consent_at: now,
        created_at: now,
        updated_at: now,
      },
    });
    const approved = await approvePurchaseInTransaction(tx, Number(row.id), params.adminId);
    return serializePurchase(approved);
  }, PROMO_STUDIO_TX_OPTIONS);
}

export async function updatePromoStudioPackageSettings(body: {
  vat_rate_bps?: number;
  purchase_requires_approval?: boolean;
}) {
  const entries: Record<string, string> = {};
  if (body.vat_rate_bps !== undefined) {
    entries[PROMO_STUDIO_BUSINESS_SETTING_VAT_RATE_BPS] = String(
      Math.max(0, Math.min(10_000, Math.floor(body.vat_rate_bps)))
    );
  }
  if (body.purchase_requires_approval !== undefined) {
    entries[PROMO_STUDIO_BUSINESS_SETTING_PURCHASE_REQUIRES_APPROVAL] = body.purchase_requires_approval
      ? '1'
      : '0';
  }
  if (Object.keys(entries).length) {
    await upsertBusinessSettings(entries);
    clearBusinessSettingsCache();
  }
  return getPromoStudioPackageSettings();
}