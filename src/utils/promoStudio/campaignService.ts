import { Prisma, promo_studio_campaigns } from '@prisma/client';
import { randomUUID } from 'crypto';
import prisma from '../../config/database';
import { normalizeStoredMedia } from '../mediaStorage';
import { upsertBusinessSettings } from '../admin/businessSetup/store';
import { clearBusinessSettingsCache } from '../consumer/businessSettings';
import {
  consumeReservedAdvertisingCreditInTransaction,
  releaseReservedAdvertisingCreditInTransaction,
  reserveAdvertisingCreditInTransaction,
  grantManualBonusCredits,
} from './adCreditService';
import { markPromoCampaignSubmissionNotified } from './adminSubmissionNotify';
import {
  assertCampaignTransition,
  effectivePromoStudioCampaignStatus,
  isPromoStudioCampaignLive,
} from './campaignLifecycle';
import { formatCampaignImages } from './creditsRead';
import {
  PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_CAMPAIGN_DURATION_DAYS,
  PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_FREE_CREDITS,
  PROMO_STUDIO_BUSINESS_SETTING_ENABLED,
  PROMO_STUDIO_BUSINESS_SETTING_MAX_ACTIVE_BANNERS,
  PROMO_STUDIO_TX_OPTIONS,
  promoStudioCampaignApproveIdempotencyKey,
  promoStudioCampaignCreditReference,
  promoStudioCampaignPendingReleaseIdempotencyKey,
  promoStudioCampaignSubmitIdempotencyKey,
} from './constants';
import { PromoStudioCampaignError, PromoStudioCreditError } from './errors';
import { getPromoStudioSettings, PromoStudioSettings } from './settings';
import { campaignNotDeletedWhere } from './campaignLifecycle';

type Tx = Prisma.TransactionClient;

async function advisoryLockCampaign(tx: Tx, campaignId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo_studio:campaign:${campaignId}`}))`;
}

function serializeCampaign(row: promo_studio_campaigns) {
  const effective = effectivePromoStudioCampaignStatus({
    status: row.status,
    expires_at: row.expires_at,
  });
  return {
    id: Number(row.id),
    restaurant_id: Number(row.restaurant_id),
    headline: row.headline,
    ...formatCampaignImages(row),
    duration_days: row.duration_days,
    status: row.status,
    effective_status: effective,
    is_live: isPromoStudioCampaignLive({
      status: row.status,
      expires_at: row.expires_at,
    }),
    credit_reservation_reference: row.credit_reservation_reference,
    credit_reservation_id:
      row.credit_reservation_id != null ? Number(row.credit_reservation_id) : null,
    submitted_at: row.submitted_at,
    approved_at: row.approved_at,
    rejected_at: row.rejected_at,
    starts_at: row.starts_at,
    expires_at: row.expires_at,
    rejection_reason: row.rejection_reason,
    is_pinned: row.is_pinned,
    impressions_count: Number(row.impressions_count),
    clicks_count: Number(row.clicks_count),
    menu_food_id: row.menu_food_id != null ? Number(row.menu_food_id) : null,
    dish_image_source: row.dish_image_source,
    banner_generation_model: row.banner_generation_model,
    banner_generated_at: row.banner_generated_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ended_early_at: row.ended_early_at,
    deleted_at: row.deleted_at,
  };
}

export async function getOwnedDraftCampaign(restaurantId: number, campaignId: number) {
  const row = await loadOwnedCampaign(restaurantId, campaignId);
  if (row.status !== 'draft') {
    throw new PromoStudioCampaignError('INVALID_STATUS', 'Only draft campaigns can be modified');
  }
  return row;
}

async function loadOwnedCampaign(restaurantId: number, campaignId: number) {
  const row = await prisma.promo_studio_campaigns.findFirst({
    where: {
      id: BigInt(campaignId),
      restaurant_id: BigInt(restaurantId),
      ...campaignNotDeletedWhere,
    },
  });
  if (!row) {
    throw new PromoStudioCampaignError('NOT_FOUND', 'Campaign not found');
  }
  return row;
}

async function countLiveActiveCampaigns(tx: Tx, excludeId?: number): Promise<number> {
  const now = new Date();
  const rows = await tx.promo_studio_campaigns.findMany({
    where: {
      status: 'active',
      ...campaignNotDeletedWhere,
      ...(excludeId ? { id: { not: BigInt(excludeId) } } : {}),
      OR: [{ expires_at: null }, { expires_at: { gt: now } }],
    },
    select: { id: true },
  });
  return rows.length;
}

export async function createVendorDraftCampaign(params: {
  restaurantId: number;
  headline: string;
  dish_image?: string | null;
  banner_image?: string | null;
}) {
  if (params.headline.length > 35) {
    throw new PromoStudioCampaignError('INVALID_INPUT', 'Headline max 35 characters');
  }
  const settings = await getPromoStudioSettings();
  const now = new Date();
  const allocRef = `promo_studio:campaign:alloc:${randomUUID()}`;

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.promo_studio_campaigns.create({
      data: {
        restaurant_id: BigInt(params.restaurantId),
        headline: params.headline.trim(),
        dish_image: params.dish_image
          ? normalizeStoredMedia(params.dish_image, '', 191)
          : null,
        banner_image: params.banner_image
          ? normalizeStoredMedia(params.banner_image, '', 191)
          : null,
        duration_days: settings.defaultCampaignDurationDays,
        status: 'draft',
        credit_reservation_reference: allocRef,
        created_at: now,
        updated_at: now,
      },
    });
    const finalRef = promoStudioCampaignCreditReference(created.id);
    return tx.promo_studio_campaigns.update({
      where: { id: created.id },
      data: {
        credit_reservation_reference: finalRef,
        updated_at: now,
      },
    });
  }, PROMO_STUDIO_TX_OPTIONS);

  return serializeCampaign(row);
}

export async function updateVendorDraftCampaign(params: {
  restaurantId: number;
  campaignId: number;
  headline?: string;
  duration_days?: number;
  dish_image?: string | null;
  banner_image?: string | null;
}) {
  const existing = await loadOwnedCampaign(params.restaurantId, params.campaignId);
  if (existing.status !== 'draft') {
    throw new PromoStudioCampaignError('INVALID_STATUS', 'Only draft campaigns can be edited');
  }
  if (params.headline != null && params.headline.length > 35) {
    throw new PromoStudioCampaignError('INVALID_INPUT', 'Headline max 35 characters');
  }
  if (params.duration_days != null) {
    const d = Math.floor(params.duration_days);
    if (!Number.isFinite(d) || d < 1 || d > 365) {
      throw new PromoStudioCampaignError('INVALID_INPUT', 'duration_days must be 1–365');
    }
  }

  const row = await prisma.promo_studio_campaigns.update({
    where: { id: existing.id },
    data: {
      ...(params.headline != null ? { headline: params.headline.trim() } : {}),
      ...(params.duration_days != null ? { duration_days: Math.floor(params.duration_days) } : {}),
      ...(params.dish_image !== undefined
        ? {
            dish_image: params.dish_image
              ? normalizeStoredMedia(params.dish_image, '', 191)
              : null,
          }
        : {}),
      ...(params.banner_image !== undefined
        ? {
            banner_image: params.banner_image
              ? normalizeStoredMedia(params.banner_image, '', 191)
              : null,
          }
        : {}),
      updated_at: new Date(),
    },
  });
  return serializeCampaign(row);
}

export async function listVendorCampaigns(restaurantId: number, page = 1, limit = 20) {
  const skip = (Math.max(page, 1) - 1) * limit;
  const where = { restaurant_id: BigInt(restaurantId), ...campaignNotDeletedWhere };
  const [total, rows] = await Promise.all([
    prisma.promo_studio_campaigns.count({ where }),
    prisma.promo_studio_campaigns.findMany({
      where,
      orderBy: { id: 'desc' },
      skip,
      take: limit,
    }),
  ]);
  return {
    total,
    page,
    limit,
    campaigns: rows.map(serializeCampaign),
  };
}

export async function getVendorCampaign(restaurantId: number, campaignId: number) {
  const row = await loadOwnedCampaign(restaurantId, campaignId);
  return serializeCampaign(row);
}

export async function submitVendorCampaign(params: {
  restaurantId: number;
  campaignId: number;
}) {
  const settings = await getPromoStudioSettings();
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(params.restaurantId) },
    select: { name: true },
  });
  if (!restaurant) {
    throw new PromoStudioCampaignError('NOT_FOUND', 'Restaurant not found');
  }

  let notifyPayload: Awaited<ReturnType<typeof markPromoCampaignSubmissionNotified>> = null;

  const row = await prisma.$transaction(async (tx) => {
    await advisoryLockCampaign(tx, params.campaignId);
    const campaign = await tx.promo_studio_campaigns.findFirst({
      where: {
        id: BigInt(params.campaignId),
        restaurant_id: BigInt(params.restaurantId),
        ...campaignNotDeletedWhere,
      },
    });
    if (!campaign) {
      throw new PromoStudioCampaignError('NOT_FOUND', 'Campaign not found');
    }

    if (campaign.status === 'pending' && campaign.submitted_at) {
      return campaign;
    }
    if (campaign.status !== 'draft') {
      throw new PromoStudioCampaignError('INVALID_STATUS', 'Only draft campaigns can be submitted');
    }
    if (!campaign.headline?.trim()) {
      throw new PromoStudioCampaignError('INVALID_INPUT', 'Headline is required');
    }
    if (!campaign.dish_image?.trim() || !campaign.banner_image?.trim()) {
      throw new PromoStudioCampaignError('INVALID_INPUT', 'Dish and banner images are required');
    }

    assertCampaignTransition('draft', 'pending');
    const now = new Date();
    let reserve;
    try {
      reserve = await reserveAdvertisingCreditInTransaction(tx, {
        restaurantId: params.restaurantId,
        campaignReference: campaign.credit_reservation_reference,
        idempotencyKey: promoStudioCampaignSubmitIdempotencyKey(campaign.id, campaign.credit_reservation_reference),
      });
    } catch (e) {
      if (e instanceof PromoStudioCreditError) {
        if (e.code === 'INSUFFICIENT_CREDITS') {
          throw new PromoStudioCampaignError('INVALID_INPUT', e.message);
        }
        throw new PromoStudioCampaignError('CONFLICT', e.message);
      }
      throw e;
    }
    if (!reserve.ok || reserve.reservationId == null) {
      throw new PromoStudioCampaignError('CONFLICT', 'Credit reservation failed');
    }

    const updated = await tx.promo_studio_campaigns.update({
      where: { id: campaign.id },
      data: {
        status: 'pending',
        duration_days: campaign.duration_days ?? settings.defaultCampaignDurationDays,
        submitted_at: now,
        credit_reservation_id: BigInt(reserve.reservationId),
        updated_at: now,
      },
    });

    notifyPayload = await markPromoCampaignSubmissionNotified(tx, {
      campaignId: params.campaignId,
      restaurantId: params.restaurantId,
      restaurantName: restaurant.name,
      headline: updated.headline,
      submittedAt: now,
    });

    return updated;
  }, PROMO_STUDIO_TX_OPTIONS);

  return {
    campaign: serializeCampaign(row),
    admin_notify: notifyPayload,
  };
}

export async function getAdminCampaignSummary(): Promise<{
  total: number;
  pending: number;
  active: number;
  pinned: number;
  expired: number;
}> {
  const base = { ...campaignNotDeletedWhere };
  const now = new Date();
  const [total, pending, activeLive, pinned, expired] = await Promise.all([
    prisma.promo_studio_campaigns.count({ where: base }),
    prisma.promo_studio_campaigns.count({ where: { ...base, status: 'pending' } }),
    prisma.promo_studio_campaigns.count({
      where: {
        ...base,
        status: 'active',
        OR: [{ expires_at: null }, { expires_at: { gt: now } }],
      },
    }),
    prisma.promo_studio_campaigns.count({
      where: {
        ...base,
        is_pinned: true,
        status: 'active',
        OR: [{ expires_at: null }, { expires_at: { gt: now } }],
      },
    }),
    prisma.promo_studio_campaigns.count({
      where: {
        ...base,
        OR: [{ status: 'expired' }, { status: 'active', expires_at: { lte: now } }],
      },
    }),
  ]);
  return { total, pending, active: activeLive, pinned, expired };
}

export async function listAdminCampaigns(query: {
  status?: string;
  restaurant_id?: number;
  search?: string;
  pinned_only?: boolean;
  page?: number;
  limit?: number;
}) {
  const page = query.page ?? 1;
  const limit = query.limit ?? 25;
  const skip = (Math.max(page, 1) - 1) * limit;
  const and: Prisma.promo_studio_campaignsWhereInput[] = [campaignNotDeletedWhere];
  if (query.pinned_only) {
    and.push({ is_pinned: true });
  }
  if (query.status?.trim()) {
    and.push({ status: query.status.trim() as promo_studio_campaigns['status'] });
  }
  if (query.restaurant_id) {
    and.push({ restaurant_id: BigInt(query.restaurant_id) });
  }
  if (query.search?.trim()) {
    and.push({ headline: { contains: query.search.trim(), mode: 'insensitive' } });
  }
  const where = and.length ? { AND: and } : {};

  const [total, rows, summary] = await Promise.all([
    prisma.promo_studio_campaigns.count({ where }),
    prisma.promo_studio_campaigns.findMany({
      where,
      orderBy: [{ is_pinned: 'desc' }, { id: 'desc' }],
      skip,
      take: limit,
    }),
    getAdminCampaignSummary(),
  ]);

  const restaurantIds = [...new Set(rows.map((r) => Number(r.restaurant_id)))];
  const restaurants = restaurantIds.length
    ? await prisma.restaurants.findMany({
        where: { id: { in: restaurantIds.map((id) => BigInt(id)) } },
        select: { id: true, name: true },
      })
    : [];
  const nameById = new Map(restaurants.map((r) => [Number(r.id), r.name]));

  return {
    total,
    page,
    limit,
    summary,
    campaigns: rows.map((r) => ({
      ...serializeCampaign(r),
      restaurant_name: nameById.get(Number(r.restaurant_id)) ?? null,
    })),
  };
}

export async function approveAdminCampaign(params: {
  campaignId: number;
  adminId: number;
}) {
  const settings = await getPromoStudioSettings();
  const row = await prisma.$transaction(async (tx) => {
    await advisoryLockCampaign(tx, params.campaignId);
    const campaign = await tx.promo_studio_campaigns.findUnique({
      where: { id: BigInt(params.campaignId) },
    });
    if (!campaign || campaign.deleted_at) {
      throw new PromoStudioCampaignError('NOT_FOUND', 'Campaign not found');
    }
    if (campaign.status === 'active' && campaign.approved_at) {
      return campaign;
    }
    if (campaign.status !== 'pending') {
      throw new PromoStudioCampaignError('INVALID_STATUS', 'Only pending campaigns can be approved');
    }

    const activeCount = await countLiveActiveCampaigns(tx, params.campaignId);
    if (activeCount >= settings.maxActiveBanners) {
      throw new PromoStudioCampaignError(
        'MAX_ACTIVE_REACHED',
        `Maximum active campaigns (${settings.maxActiveBanners}) reached`
      );
    }

    assertCampaignTransition('pending', 'active');
    const restaurantId = Number(campaign.restaurant_id);
    const consume = await consumeReservedAdvertisingCreditInTransaction(tx, {
      restaurantId,
      campaignReference: campaign.credit_reservation_reference,
      idempotencyKey: promoStudioCampaignApproveIdempotencyKey(campaign.id, campaign.credit_reservation_reference),
    });
    if (!consume.ok) {
      throw new PromoStudioCampaignError('CONFLICT', consume.msg ?? 'Failed to consume credit');
    }

    const now = new Date();
    const expires = new Date(now);
    expires.setUTCDate(expires.getUTCDate() + campaign.duration_days);

    return tx.promo_studio_campaigns.update({
      where: { id: campaign.id },
      data: {
        status: 'active',
        approved_at: now,
        approved_by_admin_id: BigInt(params.adminId),
        starts_at: now,
        expires_at: expires,
        updated_at: now,
      },
    });
  }, PROMO_STUDIO_TX_OPTIONS);

  return serializeCampaign(row);
}

export async function rejectAdminCampaign(params: {
  campaignId: number;
  adminId: number;
  reason: string;
}) {
  const reason = params.reason?.trim();
  if (!reason || reason.length > 500) {
    throw new PromoStudioCampaignError('INVALID_INPUT', 'Rejection reason is required (max 500)');
  }

  const row = await prisma.$transaction(async (tx) => {
    await advisoryLockCampaign(tx, params.campaignId);
    const campaign = await tx.promo_studio_campaigns.findUnique({
      where: { id: BigInt(params.campaignId) },
    });
    if (!campaign || campaign.deleted_at) {
      throw new PromoStudioCampaignError('NOT_FOUND', 'Campaign not found');
    }
    if (campaign.status === 'rejected') {
      return campaign;
    }
    if (campaign.status !== 'pending') {
      throw new PromoStudioCampaignError('INVALID_STATUS', 'Only pending campaigns can be rejected');
    }

    assertCampaignTransition('pending', 'rejected');
    const restaurantId = Number(campaign.restaurant_id);
    const release = await releaseReservedAdvertisingCreditInTransaction(tx, {
      restaurantId,
      campaignReference: campaign.credit_reservation_reference,
      idempotencyKey: promoStudioCampaignPendingReleaseIdempotencyKey(
        campaign.id,
        campaign.credit_reservation_reference
      ),
    });
    if (!release.ok) {
      throw new PromoStudioCampaignError('CONFLICT', release.msg ?? 'Failed to release credit');
    }

    const now = new Date();
    return tx.promo_studio_campaigns.update({
      where: { id: campaign.id },
      data: {
        status: 'rejected',
        rejected_at: now,
        rejected_by_admin_id: BigInt(params.adminId),
        rejection_reason: reason,
        updated_at: now,
      },
    });
  }, PROMO_STUDIO_TX_OPTIONS);

  return serializeCampaign(row);
}

export async function setAdminCampaignPinned(params: {
  campaignId: number;
  pinned: boolean;
}) {
  return prisma.$transaction(async (tx) => {
    await advisoryLockCampaign(tx, params.campaignId);
    const campaign = await tx.promo_studio_campaigns.findUnique({
      where: { id: BigInt(params.campaignId) },
    });
    if (!campaign || campaign.deleted_at) {
      throw new PromoStudioCampaignError('NOT_FOUND', 'Campaign not found');
    }
    if (params.pinned && campaign.status !== 'active') {
      throw new PromoStudioCampaignError('INVALID_STATUS', 'Only active campaigns can be pinned');
    }
    if (
      params.pinned &&
      !isPromoStudioCampaignLive({ status: campaign.status, expires_at: campaign.expires_at })
    ) {
      throw new PromoStudioCampaignError('INVALID_STATUS', 'Cannot pin expired campaign');
    }

    const now = new Date();
    if (params.pinned) {
      await tx.promo_studio_campaigns.updateMany({
        where: { is_pinned: true, id: { not: campaign.id } },
        data: { is_pinned: false, updated_at: now },
      });
    }

    const updated = await tx.promo_studio_campaigns.update({
      where: { id: campaign.id },
      data: { is_pinned: params.pinned, updated_at: now },
    });
    return serializeCampaign(updated);
  }, PROMO_STUDIO_TX_OPTIONS);
}

export async function expireDuePromoStudioCampaigns(now = new Date()): Promise<number> {
  const due = await prisma.promo_studio_campaigns.findMany({
    where: {
      status: 'active',
      expires_at: { lte: now },
    },
    select: { id: true },
    take: 200,
  });
  if (!due.length) return 0;

  const result = await prisma.promo_studio_campaigns.updateMany({
    where: {
      id: { in: due.map((d) => d.id) },
      status: 'active',
      expires_at: { lte: now },
    },
    data: { status: 'expired', is_pinned: false, updated_at: now },
  });
  return result.count;
}

export async function updatePromoStudioSettings(body: Partial<PromoStudioSettings>) {
  const entries: Record<string, string> = {};
  if (body.enabled !== undefined) {
    entries[PROMO_STUDIO_BUSINESS_SETTING_ENABLED] = body.enabled ? '1' : '0';
  }
  if (body.defaultFreeCredits !== undefined) {
    entries[PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_FREE_CREDITS] = String(
      Math.max(1, Math.floor(body.defaultFreeCredits))
    );
  }
  if (body.defaultCampaignDurationDays !== undefined) {
    entries[PROMO_STUDIO_BUSINESS_SETTING_DEFAULT_CAMPAIGN_DURATION_DAYS] = String(
      Math.max(1, Math.floor(body.defaultCampaignDurationDays))
    );
  }
  if (body.maxActiveBanners !== undefined) {
    entries[PROMO_STUDIO_BUSINESS_SETTING_MAX_ACTIVE_BANNERS] = String(
      Math.max(1, Math.floor(body.maxActiveBanners))
    );
  }
  if (Object.keys(entries).length) {
    await upsertBusinessSettings(entries);
    clearBusinessSettingsCache();
  }
  return getPromoStudioSettings();
}

export async function grantAdminPromoBonusCredits(params: {
  restaurantId: number;
  amount: number;
  idempotencyKey: string;
  adminId: number;
  note?: string;
}) {
  try {
    return await grantManualBonusCredits({
      restaurantId: params.restaurantId,
      amount: params.amount,
      idempotencyKey: params.idempotencyKey,
      adminId: params.adminId,
      note: params.note,
    });
  } catch (e) {
    if (e instanceof PromoStudioCreditError) {
      throw new PromoStudioCampaignError('INVALID_INPUT', e.message);
    }
    throw e;
  }
}

export { serializeCampaign };