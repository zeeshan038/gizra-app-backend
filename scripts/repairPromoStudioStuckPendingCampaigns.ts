/**
 * Repair Promo Studio campaigns stuck in `pending` without a live credit reservation
 * (withdraw → resubmit bug: approve fails with "Reservation is released").
 *
 * Each stuck campaign is moved back to `draft` with a fresh credit reference so the
 * restaurant can resubmit (which reserves a credit properly). No credits are touched.
 *
 * Usage:
 *   npx ts-node scripts/repairPromoStudioStuckPendingCampaigns.ts          # dry-run
 *   npx ts-node scripts/repairPromoStudioStuckPendingCampaigns.ts --apply  # writes
 */
import dotenv from 'dotenv';
import { randomUUID } from 'crypto';
import prisma from '../src/config/database';
import { promoStudioCampaignCycleCreditReference } from '../src/utils/promoStudio/constants';

dotenv.config();

const APPLY = process.argv.includes('--apply');

async function main() {
  const pending = await prisma.promo_studio_campaigns.findMany({
    where: { status: 'pending', deleted_at: null },
    orderBy: { id: 'asc' },
  });

  let stuck = 0;
  let repaired = 0;

  for (const campaign of pending) {
    const reservation = await prisma.restaurant_ad_credit_reservations.findUnique({
      where: { campaign_reference: campaign.credit_reservation_reference },
    });
    if (reservation?.status === 'pending') continue;

    stuck++;
    console.log(
      `[stuck] campaign=${campaign.id} restaurant=${campaign.restaurant_id} ` +
        `headline="${campaign.headline}" ref=${campaign.credit_reservation_reference} ` +
        `reservation=${reservation ? `${reservation.id}:${reservation.status}` : 'missing'}`
    );
    if (!APPLY) continue;

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo_studio:campaign:${campaign.id}`}))`;
      const fresh = await tx.promo_studio_campaigns.findUnique({ where: { id: campaign.id } });
      if (!fresh || fresh.status !== 'pending' || fresh.deleted_at) return false;
      const res = await tx.restaurant_ad_credit_reservations.findUnique({
        where: { campaign_reference: fresh.credit_reservation_reference },
      });
      if (res?.status === 'pending') return false;

      await tx.promo_studio_campaigns.update({
        where: { id: fresh.id },
        data: {
          status: 'draft',
          submitted_at: null,
          credit_reservation_id: null,
          credit_reservation_reference: promoStudioCampaignCycleCreditReference(
            fresh.id,
            randomUUID()
          ),
          updated_at: new Date(),
        },
      });
      return true;
    });
    if (result) repaired++;
  }

  console.log(
    `\npending=${pending.length} stuck=${stuck} ` +
      (APPLY ? `repaired=${repaired}` : '(dry-run — pass --apply to move stuck campaigns to draft)')
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
