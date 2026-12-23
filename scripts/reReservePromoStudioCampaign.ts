/**
 * Re-reserve advertising credit for ONE Promo Studio campaign stuck in `pending` whose
 * reservation is released/missing ("Reservation is released" on approve).
 * Afterwards the admin can approve it normally from the panel.
 *
 * Takes 1 credit into reserve from the restaurant (the old one was already released back).
 *
 * Usage:
 *   npx ts-node scripts/reReservePromoStudioCampaign.ts <campaignId>          # dry-run
 *   npx ts-node scripts/reReservePromoStudioCampaign.ts <campaignId> --apply  # writes
 */
import dotenv from 'dotenv';
import { randomUUID } from 'crypto';
import prisma from '../src/config/database';
import { reserveAdvertisingCreditInTransaction } from '../src/utils/promoStudio/adCreditService';
import {
  PROMO_STUDIO_TX_OPTIONS,
  promoStudioCampaignCycleCreditReference,
  promoStudioCampaignSubmitIdempotencyKey,
} from '../src/utils/promoStudio/constants';

dotenv.config();

const APPLY = process.argv.includes('--apply');
const campaignId = Number(process.argv[2]);

async function main() {
  if (!Number.isInteger(campaignId) || campaignId <= 0) {
    throw new Error('Usage: reReservePromoStudioCampaign.ts <campaignId> [--apply]');
  }

  const campaign = await prisma.promo_studio_campaigns.findUnique({
    where: { id: BigInt(campaignId) },
  });
  if (!campaign || campaign.deleted_at) throw new Error('Campaign not found');
  if (campaign.status !== 'pending') throw new Error(`Campaign is ${campaign.status}, not pending`);

  const reservation = await prisma.restaurant_ad_credit_reservations.findUnique({
    where: { campaign_reference: campaign.credit_reservation_reference },
  });
  const account = await prisma.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: campaign.restaurant_id },
  });

  console.log(
    `campaign=${campaign.id} restaurant=${campaign.restaurant_id} headline="${campaign.headline}"\n` +
      `ref=${campaign.credit_reservation_reference}\n` +
      `reservation=${reservation ? `${reservation.id}:${reservation.status}` : 'missing'}\n` +
      `credits available=${account?.available_credits ?? 0} reserved=${account?.reserved_credits ?? 0}`
  );

  if (reservation?.status === 'pending') {
    console.log('Reservation is already pending — nothing to do, approve from the panel.');
    return;
  }
  if (!APPLY) {
    console.log('\nDry-run. Pass --apply to reserve 1 credit under a fresh reference.');
    return;
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`promo_studio:campaign:${campaignId}`}))`;
    const fresh = await tx.promo_studio_campaigns.findUnique({ where: { id: campaign.id } });
    if (!fresh || fresh.status !== 'pending' || fresh.deleted_at) {
      throw new Error('Campaign changed state; aborting');
    }

    const newRef = promoStudioCampaignCycleCreditReference(fresh.id, randomUUID());
    const reserve = await reserveAdvertisingCreditInTransaction(tx, {
      restaurantId: Number(fresh.restaurant_id),
      campaignReference: newRef,
      idempotencyKey: promoStudioCampaignSubmitIdempotencyKey(fresh.id, newRef),
    });
    if (!reserve.ok || reserve.reservationId == null) {
      throw new Error(`Reserve failed: ${reserve.msg ?? 'unknown'}`);
    }

    return tx.promo_studio_campaigns.update({
      where: { id: fresh.id },
      data: {
        credit_reservation_reference: newRef,
        credit_reservation_id: BigInt(reserve.reservationId),
        updated_at: new Date(),
      },
    });
  }, PROMO_STUDIO_TX_OPTIONS);

  console.log(`\nDone. New ref=${updated.credit_reservation_reference} — approve it from the admin panel.`);
}

main()
  .catch((e) => {
    console.error(e.message ?? e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
