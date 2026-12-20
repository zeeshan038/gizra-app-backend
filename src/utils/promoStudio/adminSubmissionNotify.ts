import { Prisma } from '@prisma/client';
import type { AdminPromoStudioCampaignSubmittedPayload } from '../../types/sockets/realtime';

type Tx = Prisma.TransactionClient;

export function promoStudioSubmissionNotifyEventId(campaignId: number | bigint): string {
  return `promo_studio:campaign_submitted:${campaignId}`;
}

/** Idempotent mark inside submit transaction. Returns socket payload only on first notify. */
export async function markPromoCampaignSubmissionNotified(
  tx: Tx,
  params: {
    campaignId: number;
    restaurantId: number;
    restaurantName: string;
    headline: string;
    submittedAt: Date;
  }
): Promise<AdminPromoStudioCampaignSubmittedPayload | null> {
  const eventId = promoStudioSubmissionNotifyEventId(params.campaignId);
  const row = await tx.promo_studio_campaigns.findUnique({
    where: { id: BigInt(params.campaignId) },
    select: { submission_admin_notified_at: true, submission_notify_event_id: true },
  });
  if (!row) return null;
  if (row.submission_admin_notified_at) {
    return null;
  }

  const now = new Date();
  await tx.promo_studio_campaigns.update({
    where: { id: BigInt(params.campaignId) },
    data: {
      submission_admin_notified_at: now,
      submission_notify_event_id: eventId,
      updated_at: now,
    },
  });

  return {
    event_id: eventId,
    campaign_id: String(params.campaignId),
    restaurant_id: params.restaurantId,
    restaurant_name: params.restaurantName,
    headline: params.headline,
    submitted_at: params.submittedAt.toISOString(),
  };
}