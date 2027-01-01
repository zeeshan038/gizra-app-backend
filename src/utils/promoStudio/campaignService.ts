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
import {
  PROMO_PRODUCT_SELECT,
  PromoProductRow,
  campaignDiscountStatus,
  currentProductDiscount,
  isPromoProductAvailable,
  serializePromoProduct,
  validateCampaignProduct,
  campaignBannerDiscount,
  campaignDiscountConfigProblem,
} from './productDiscount';
import {
  CAMPAIGN_DISCOUNTS_ENABLED_KEY,
  CAMPAIGN_DISCOUNTS_RESTAURANTS_KEY,
  getCampaignDiscountRollout,
  isCampaignDiscountAllowed,
} from '../pricing/promoDiscount';

type Tx = Prisma.TransactionClient;

export async function advisoryLockCampaign(tx: Tx, campaignId: number): Promise<void> {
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
    product_id: row.menu_food_id != null ? Number(row.menu_food_id) : null,
    supporting_text: row.supporting_text,
    footer_text: row.footer_text,
    language: row.language,
    banner_source: row.banner_source,
    banner_mentions_discount: row.banner_mentions_discount,
    dish_image_source: row.dish_image_source,
    banner_generation_model: row.banner_generation_model,
    banner_generated_at: row.banner_generated_at,
    campaign_discount: row.promo_discount_type
      ? {
          type: row.promo_discount_type,
          value: Number(row.promo_discount_value),
          scope: row.promo_scope,
        }
      : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ended_early_at: row.ended_early_at,
    deleted_at: row.deleted_at,
  };
}

export async function loadCampaignProducts(
  rows: Array<Pick<promo_studio_campaigns, 'menu_food_id'>>,
  db: Tx = prisma as unknown as Tx
): Promise<Map<string, PromoProductRow>> {
  const ids = [...new Set(rows.flatMap((r) => (r.menu_food_id != null ? [r.menu_food_id] : [])))];
  if (!ids.length) return new Map();
  const products = await db.food.findMany({
    where: { id: { in: ids } },
    select: PROMO_PRODUCT_SELECT,
  });
  return new Map(products.map((p) => [p.id.toString(), p]));
}

/** Campaign plus its live product, current discount and whether an advertised discount still holds. */
export async function describeCampaigns(rows: promo_studio_campaigns[]) {
  const [products, rollout] = await Promise.all([
    loadCampaignProducts(rows),
    getCampaignDiscountRollout(),
  ]);
  return rows.map((row) => {
    const product = products.get(String(row.menu_food_id)) ?? null;
    const allowed = rollout.enabled && rollout.restaurantIds.includes(Number(row.restaurant_id));
    const discount = product ? campaignBannerDiscount(row, product, allowed) : null;
    return {
      campaign_discounts_allowed: allowed,
      discount_problem: campaignDiscountConfigProblem(row, product, allowed),
      product_discount: product ? currentProductDiscount(product) : null,
      ...serializeCampaign(row),
      product: product ? serializePromoProduct(product, Number(row.restaurant_id)) : null,
      discount,
      discount_status: campaignDiscountStatus(row, discount),
    };
  });
}

export async function describeCampaign(row: promo_studio_campaigns) {
  return (await describeCampaigns([row]))[0];
}

export async function getOwnedDraftCampaign(
  restaurantId: number,
  campaignId: number,
  db: Tx = prisma as unknown as Tx
) {
  const row = await loadOwnedCampaign(restaurantId, campaignId, db);
  if (row.status !== 'draft') {
    throw new PromoStudioCampaignError('INVALID_STATUS', 'Only draft campaigns can be modified');
  }
  return row;
}

async function loadOwnedCampaign(
  restaurantId: number,
  campaignId: number,
  db: Tx = prisma as unknown as Tx
) {
  const row = await db.promo_studio_campaigns.findFirst({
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

export type DraftTextPatch = {
  headline?: string;
  supporting_text?: string | null;
  footer_text?: string | null;
  language?: string;
  duration_days?: number;
  banner_mentions_discount?: boolean;
  promo_discount_type?: 'percent' | 'amount' | null;
  promo_discount_value?: number | null;
  promo_scope?: 'product' | 'restaurant' | null;
};

export async function createVendorDraftCampaign(params: {
  restaurantId: number;
  headline: string;
  supporting_text?: string | null;
  footer_text?: string | null;
  language?: string | null;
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
        supporting_text: params.supporting_text?.trim() || null,
        footer_text: params.footer_text?.trim() || null,
        language: params.language ?? null,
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
    campaigns: await describeCampaigns(rows),
  };
}

export async function getVendorCampaign(restaurantId: number, campaignId: number) {
  const row = await loadOwnedCampaign(restaurantId, campaignId);
  return describeCampaign(row);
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
    if (!campaign.banner_image?.trim()) {
      throw new PromoStudioCampaignError('INVALID_INPUT', 'A banner image is required');
    }
    if (campaign.banner_source !== 'upload' && !campaign.dish_image?.trim()) {
      throw new PromoStudioCampaignError('INVALID_INPUT', 'A product photo is required');
    }
    const products = await loadCampaignProducts([campaign], tx);
    const claimSnapshot = validateCampaignProduct(
      campaign,
      products.get(String(campaign.menu_food_id)) ?? null,
      await isCampaignDiscountAllowed(params.restaurantId)
    );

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
        banner_source: campaign.banner_source ?? 'ai',
        ...claimSnapshot,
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
  const campaigns = await describeCampaigns(rows);

  return {
    total,
    page,
    limit,
    summary,
    campaigns: campaigns.map((c) => ({
      ...c,
      restaurant_name: nameById.get(c.restaurant_id) ?? null,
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

    const allowed = await isCampaignDiscountAllowed(Number(campaign.restaurant_id));
    const product =
      (await loadCampaignProducts([campaign], tx)).get(String(campaign.menu_food_id)) ?? null;
    if (campaign.promo_discount_type) {
      // Never approve a campaign whose discount customers would not actually get.
      const problem = campaignDiscountConfigProblem(campaign, product, allowed);
      if (problem) throw new PromoStudioCampaignError('CONFLICT', problem);
      if (!isPromoProductAvailable(product, Number(campaign.restaurant_id))) {
        throw new PromoStudioCampaignError('CONFLICT', 'The promoted product is no longer available');
      }
    }

    // Checked before the credit is consumed: such a banner would never be shown to customers.
    // Campaigns submitted before product banners existed (no banner_source) are not affected.
    if (campaign.banner_source) {
      if (!isPromoProductAvailable(product, Number(campaign.restaurant_id))) {
        throw new PromoStudioCampaignError('CONFLICT', 'The promoted product is no longer available');
      }
      const discount = campaignBannerDiscount(campaign, product, allowed);
      if (campaignDiscountStatus(campaign, discount) === 'stale') {
        throw new PromoStudioCampaignError(
          'CONFLICT',
          'The product discount changed after submission, so the banner is no longer accurate'
        );
      }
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
  if (body.campaignDiscountsEnabled !== undefined) {
    entries[CAMPAIGN_DISCOUNTS_ENABLED_KEY] = body.campaignDiscountsEnabled ? '1' : '0';
  }
  if (body.campaignDiscountRestaurantIds !== undefined) {
    entries[CAMPAIGN_DISCOUNTS_RESTAURANTS_KEY] = body.campaignDiscountRestaurantIds.join(',');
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
      const code =
        e.code === 'RESTAURANT_NOT_FOUND'
          ? 'NOT_FOUND'
          : e.code === 'IDEMPOTENCY_CONFLICT'
            ? 'CONFLICT'
            : 'INVALID_INPUT';
      throw new PromoStudioCampaignError(code, e.message);
    }
    throw e;
  }
}

export { serializeCampaign };