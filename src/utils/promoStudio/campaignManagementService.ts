import { randomUUID } from 'crypto';
import { Prisma, promo_studio_campaigns } from '@prisma/client';
import prisma from '../../config/database';
import { releaseReservedAdvertisingCreditInTransaction } from './adCreditService';
import { assertCampaignTransition, campaignNotDeletedWhere } from './campaignLifecycle';
import {
  PROMO_STUDIO_TX_OPTIONS,
  promoStudioCampaignAdminDeleteIdempotencyKey,
  promoStudioCampaignCycleCreditReference,
  promoStudioCampaignEndEarlyIdempotencyKey,
  promoStudioCampaignVendorDeleteIdempotencyKey,
  promoStudioCampaignWithdrawIdempotencyKey,
} from './constants';
import { PromoStudioCampaignError } from './errors';
import { serializeCampaign } from './campaignService';

type Tx = Prisma.TransactionClient;

export type PromoStudioCreditEffect = 'none' | 'released_reserved' | 'no_refund';

async function advisoryLockCampaign(tx: Tx, campaignId: number): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo_studio:campaign:${campaignId}`}))`;
}

async function releasePendingReservationInTx(
  tx: Tx,
  campaign: promo_studio_campaigns,
  idempotencyKey: string
): Promise<void> {
  if (campaign.status !== 'pending') return;
  const restaurantId = Number(campaign.restaurant_id);
  const release = await releaseReservedAdvertisingCreditInTransaction(tx, {
    restaurantId,
    campaignReference: campaign.credit_reservation_reference,
    idempotencyKey,
  });
  if (!release.ok) {
    throw new PromoStudioCampaignError('CONFLICT', release.msg ?? 'Failed to release credit');
  }
}

function creditEffectForStatus(status: promo_studio_campaigns['status']): PromoStudioCreditEffect {
  if (status === 'pending') return 'released_reserved';
  if (status === 'active') return 'no_refund';
  return 'none';
}

export async function withdrawVendorCampaign(params: {
  restaurantId: number;
  campaignId: number;
}): Promise<{ campaign: ReturnType<typeof serializeCampaign>; credit_effect: PromoStudioCreditEffect }> {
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
    if (campaign.status === 'draft') {
      return { row: campaign, credit_effect: 'none' as PromoStudioCreditEffect };
    }
    if (campaign.status !== 'pending') {
      throw new PromoStudioCampaignError(
        'INVALID_STATUS',
        'Only pending campaigns can be withdrawn'
      );
    }

    await releasePendingReservationInTx(
      tx,
      campaign,
      promoStudioCampaignWithdrawIdempotencyKey(campaign.id, campaign.credit_reservation_reference)
    );
    assertCampaignTransition('pending', 'draft');
    const now = new Date();
    const updated = await tx.promo_studio_campaigns.update({
      where: { id: campaign.id },
      data: {
        status: 'draft',
        submitted_at: null,
        credit_reservation_id: null,
        // Released reservation stays tied to the old reference; next submit needs a fresh one.
        credit_reservation_reference: promoStudioCampaignCycleCreditReference(
          campaign.id,
          randomUUID()
        ),
        updated_at: now,
      },
    });
    return { row: updated, credit_effect: 'released_reserved' as PromoStudioCreditEffect };
  }, PROMO_STUDIO_TX_OPTIONS);

  return { campaign: serializeCampaign(row.row), credit_effect: row.credit_effect };
}

async function softDeleteCampaignInTx(
  tx: Tx,
  campaign: promo_studio_campaigns,
  params: {
    actor: 'vendor' | 'admin';
    actorId: number;
    reason?: string | null;
    releaseIdempotencyKey: string;
  }
): Promise<{ row: promo_studio_campaigns; credit_effect: PromoStudioCreditEffect }> {
  if (campaign.deleted_at) {
    return { row: campaign, credit_effect: 'none' };
  }

  let creditEffect = creditEffectForStatus(campaign.status);
  if (campaign.status === 'pending') {
    try {
      await releasePendingReservationInTx(tx, campaign, params.releaseIdempotencyKey);
    } catch (e) {
      if (e instanceof PromoStudioCampaignError && e.code === 'CONFLICT') {
        const fresh = await tx.promo_studio_campaigns.findUnique({ where: { id: campaign.id } });
        if (fresh?.status !== 'pending') {
          creditEffect = 'released_reserved';
        } else {
          throw e;
        }
      } else {
        throw e;
      }
    }
  }

  const now = new Date();
  const row = await tx.promo_studio_campaigns.update({
    where: { id: campaign.id },
    data: {
      deleted_at: now,
      deleted_by_id: BigInt(params.actorId),
      deleted_by_actor: params.actor,
      deletion_reason: params.reason?.trim()?.slice(0, 500) ?? null,
      is_pinned: false,
      updated_at: now,
    },
  });
  return { row, credit_effect: creditEffect };
}

export async function deleteVendorCampaign(params: {
  restaurantId: number;
  vendorId: number;
  campaignId: number;
  reason?: string;
}): Promise<{ campaign: ReturnType<typeof serializeCampaign>; credit_effect: PromoStudioCreditEffect }> {
  const result = await prisma.$transaction(async (tx) => {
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
    return softDeleteCampaignInTx(tx, campaign, {
      actor: 'vendor',
      actorId: params.vendorId,
      reason: params.reason,
      releaseIdempotencyKey: promoStudioCampaignVendorDeleteIdempotencyKey(
        campaign.id,
        campaign.credit_reservation_reference
      ),
    });
  }, PROMO_STUDIO_TX_OPTIONS);

  return { campaign: serializeCampaign(result.row), credit_effect: result.credit_effect };
}

export async function deleteAdminCampaign(params: {
  campaignId: number;
  adminId: number;
  reason?: string;
}): Promise<{ campaign: ReturnType<typeof serializeCampaign>; credit_effect: PromoStudioCreditEffect }> {
  const result = await prisma.$transaction(async (tx) => {
    await advisoryLockCampaign(tx, params.campaignId);
    const campaign = await tx.promo_studio_campaigns.findUnique({
      where: { id: BigInt(params.campaignId) },
    });
    if (!campaign || campaign.deleted_at) {
      if (campaign?.deleted_at) {
        return { row: campaign, credit_effect: 'none' as PromoStudioCreditEffect };
      }
      throw new PromoStudioCampaignError('NOT_FOUND', 'Campaign not found');
    }
    return softDeleteCampaignInTx(tx, campaign, {
      actor: 'admin',
      actorId: params.adminId,
      reason: params.reason,
      releaseIdempotencyKey: promoStudioCampaignAdminDeleteIdempotencyKey(
        campaign.id,
        campaign.credit_reservation_reference
      ),
    });
  }, PROMO_STUDIO_TX_OPTIONS);

  return { campaign: serializeCampaign(result.row), credit_effect: result.credit_effect };
}

export async function endCampaignEarly(params: {
  campaignId: number;
  actor: 'vendor' | 'admin';
  actorId: number;
  restaurantId?: number;
}): Promise<{ campaign: ReturnType<typeof serializeCampaign>; credit_effect: PromoStudioCreditEffect }> {
  const row = await prisma.$transaction(async (tx) => {
    await advisoryLockCampaign(tx, params.campaignId);
    const where: Prisma.promo_studio_campaignsWhereInput = {
      id: BigInt(params.campaignId),
      ...campaignNotDeletedWhere,
    };
    if (params.actor === 'vendor') {
      if (!params.restaurantId) {
        throw new PromoStudioCampaignError('INVALID_INPUT', 'restaurantId required');
      }
      where.restaurant_id = BigInt(params.restaurantId);
    }

    const campaign = await tx.promo_studio_campaigns.findFirst({ where });
    if (!campaign) {
      throw new PromoStudioCampaignError('NOT_FOUND', 'Campaign not found');
    }
    if (campaign.status === 'expired' && campaign.ended_early_at) {
      return campaign;
    }
    if (campaign.status !== 'active') {
      throw new PromoStudioCampaignError(
        'INVALID_STATUS',
        'Only active campaigns can be ended early'
      );
    }

    const now = new Date();
    return tx.promo_studio_campaigns.update({
      where: { id: campaign.id },
      data: {
        status: 'expired',
        expires_at: now,
        ended_early_at: now,
        is_pinned: false,
        updated_at: now,
      },
    });
  }, PROMO_STUDIO_TX_OPTIONS);

  return { campaign: serializeCampaign(row), credit_effect: 'no_refund' };
}