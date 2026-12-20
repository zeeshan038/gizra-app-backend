import { Prisma, promo_studio_campaign_status } from '@prisma/client';

export const campaignNotDeletedWhere: Prisma.promo_studio_campaignsWhereInput = {
  deleted_at: null,
};

export type PromoStudioCampaignStatus = promo_studio_campaign_status;

export function assertCampaignTransition(
  from: PromoStudioCampaignStatus,
  to: PromoStudioCampaignStatus
): void {
  const allowed: Record<PromoStudioCampaignStatus, PromoStudioCampaignStatus[]> = {
    draft: ['pending'],
    pending: ['active', 'rejected', 'draft'],
    active: ['expired'],
    rejected: [],
    expired: [],
  };
  if (!allowed[from].includes(to)) {
    throw new Error(`Invalid campaign status transition ${from} -> ${to}`);
  }
}

/** Active in DB and not past expiry (worker may still flip status to expired). */
export function isPromoStudioCampaignLive(params: {
  status: PromoStudioCampaignStatus;
  expires_at: Date | null;
  now?: Date;
}): boolean {
  if (params.status !== 'active') return false;
  if (!params.expires_at) return false;
  const now = params.now ?? new Date();
  return params.expires_at.getTime() > now.getTime();
}

export function effectivePromoStudioCampaignStatus(params: {
  status: PromoStudioCampaignStatus;
  expires_at: Date | null;
  now?: Date;
}): PromoStudioCampaignStatus {
  if (params.status === 'active' && params.expires_at) {
    const now = params.now ?? new Date();
    if (params.expires_at.getTime() <= now.getTime()) return 'expired';
  }
  return params.status;
}