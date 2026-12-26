/**
 * Promo Studio campaign management — soft delete, withdraw, end early, carousel exclusion.
 * Run: npm run test:promo-studio-campaign-management:integration
 */
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import prisma from '../src/config/database';
import { grantFreeTrialForRestaurant } from '../src/utils/promoStudio/adCreditService';
import {
  approveAdminCampaign,
  createVendorDraftCampaign,
  listVendorCampaigns,
  submitVendorCampaign,
} from '../src/utils/promoStudio/campaignService';
import {
  deleteVendorCampaign,
  endCampaignEarly,
  withdrawVendorCampaign,
} from '../src/utils/promoStudio/campaignManagementService';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const TAG = `promo-mgmt-${Date.now().toString(36)}`;
let failures = 0;

function pass(name: string) {
  console.log(`  ✓ ${name}`);
}

function fail(name: string, detail: string) {
  console.log(`  ✗ ${name} — ${detail}`);
  failures += 1;
}

function assertOk(name: string, ok: boolean, detail = '') {
  if (ok) pass(name);
  else fail(name, detail);
}

async function createFixtureRestaurant() {
  const suffix = crypto.randomUUID().slice(0, 8);
  const phone = `9${String(Date.now()).slice(-9)}`;
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const vendor = await tx.vendors.create({
      data: {
        f_name: TAG,
        l_name: 'mgmt-test',
        email: `${TAG}-${suffix}@example.com`,
        phone,
        password: 'x',
        status: true,
        created_at: now,
        updated_at: now,
      },
    });
    const restaurant = await tx.restaurants.create({
      data: {
        name: `${TAG} restaurant ${suffix}`,
        phone: `8${String(Date.now()).slice(-8)}`,
        vendor_id: Number(vendor.id),
        status: true,
        active: true,
        delivery: true,
        created_at: now,
        updated_at: now,
      },
    });
    return { restaurantId: Number(restaurant.id), vendorId: Number(vendor.id) };
  });
}

async function seedImages(restaurantId: number, campaignId: number) {
  const product = await prisma.food.create({
    data: { name: TAG, price: 10, restaurant_id: restaurantId, status: true },
  });
  await prisma.promo_studio_campaigns.update({
    where: { id: BigInt(campaignId) },
    data: {
      menu_food_id: product.id,
      dish_image: `promo-studio/restaurants/${restaurantId}/campaigns/${campaignId}/dish/test.jpg`,
      banner_image: `promo-studio/restaurants/${restaurantId}/campaigns/${campaignId}/banners/test.jpg`,
    },
  });
}

async function cleanupRestaurant(restaurantId: number) {
  await prisma.food.deleteMany({ where: { restaurant_id: restaurantId } });
  await prisma.promo_studio_campaigns.deleteMany({ where: { restaurant_id: BigInt(restaurantId) } });
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { vendor_id: true },
  });
  const account = await prisma.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: BigInt(restaurantId) },
  });
  if (account) {
    await prisma.restaurant_ad_credit_transactions.deleteMany({ where: { account_id: account.id } });
    await prisma.restaurant_ad_credit_reservations.deleteMany({ where: { account_id: account.id } });
    await prisma.restaurant_ad_credit_accounts.delete({ where: { id: account.id } });
  }
  await prisma.restaurants.delete({ where: { id: BigInt(restaurantId) } }).catch(() => undefined);
  if (restaurant?.vendor_id != null) {
    await prisma.vendors.delete({ where: { id: BigInt(Number(restaurant.vendor_id)) } }).catch(() => undefined);
  }
}

async function main() {
  await upsertBusinessSettings({ promo_studio_enabled: '1', promo_studio_max_active_banners: '10' });

  const { restaurantId, vendorId } = await createFixtureRestaurant();
  await grantFreeTrialForRestaurant(restaurantId);

  let pendingCampaignId = 0;
  let activeCampaignId = 0;

  try {
    const draftA = await createVendorDraftCampaign({ restaurantId, headline: 'Pending withdraw' });
    pendingCampaignId = draftA.id;
    await seedImages(restaurantId, pendingCampaignId);
    await submitVendorCampaign({ restaurantId, campaignId: pendingCampaignId });

    const accountReserved = await prisma.restaurant_ad_credit_accounts.findUnique({
      where: { restaurant_id: BigInt(restaurantId) },
    });
    assertOk('pending has reserved credit', (accountReserved?.reserved_credits ?? 0) === 1);

    const withdrawn = await withdrawVendorCampaign({ restaurantId, campaignId: pendingCampaignId });
    assertOk('withdraw returns draft', withdrawn.campaign.status === 'draft');
    assertOk('withdraw credit released', withdrawn.credit_effect === 'released_reserved');

    const accountAfterWithdraw = await prisma.restaurant_ad_credit_accounts.findUnique({
      where: { restaurant_id: BigInt(restaurantId) },
    });
    assertOk('reserved cleared after withdraw', (accountAfterWithdraw?.reserved_credits ?? 0) === 0);

    await submitVendorCampaign({ restaurantId, campaignId: pendingCampaignId });
    const deletedPending = await deleteVendorCampaign({
      restaurantId,
      vendorId,
      campaignId: pendingCampaignId,
    });
    assertOk('pending delete soft', deletedPending.campaign.deleted_at != null);
    assertOk('pending delete releases', deletedPending.credit_effect === 'released_reserved');

    const listAfterDelete = await listVendorCampaigns(restaurantId);
    assertOk('pending hidden from vendor list', !listAfterDelete.campaigns.some((c) => c.id === pendingCampaignId));

    const draftB = await createVendorDraftCampaign({ restaurantId, headline: 'Active end test' });
    activeCampaignId = draftB.id;
    await seedImages(restaurantId, activeCampaignId);
    await submitVendorCampaign({ restaurantId, campaignId: activeCampaignId });
    const approved = await approveAdminCampaign({ campaignId: activeCampaignId, adminId: 1 });
    assertOk('active approved', approved.status === 'active');

    await prisma.promo_studio_campaigns.update({
      where: { id: BigInt(activeCampaignId) },
      data: { is_pinned: true },
    });

    const ended = await endCampaignEarly({
      campaignId: activeCampaignId,
      actor: 'vendor',
      actorId: vendorId,
      restaurantId,
    });
    assertOk('end early expired', ended.campaign.status === 'expired');
    assertOk('end early no refund', ended.credit_effect === 'no_refund');

    const rowEnded = await prisma.promo_studio_campaigns.findUnique({
      where: { id: BigInt(activeCampaignId) },
    });
    assertOk('pin cleared on end', rowEnded?.is_pinned === false);
    assertOk('ended_early_at set', rowEnded?.ended_early_at != null);

    const draftC = await createVendorDraftCampaign({ restaurantId, headline: 'Carousel live' });
    const carouselCampaignId = draftC.id;
    await seedImages(restaurantId, carouselCampaignId);
    await submitVendorCampaign({ restaurantId, campaignId: carouselCampaignId });
    await approveAdminCampaign({ campaignId: carouselCampaignId, adminId: 1 });

    const now = new Date();
    const carouselEligible = async () =>
      prisma.promo_studio_campaigns.count({
        where: {
          id: BigInt(carouselCampaignId),
          status: 'active',
          deleted_at: null,
          approved_at: { not: null },
          expires_at: { gt: now },
          banner_image: { not: null },
        },
      });

    assertOk('carousel query includes live campaign', (await carouselEligible()) === 1);

    await deleteVendorCampaign({ restaurantId, vendorId, campaignId: carouselCampaignId });
    assertOk('carousel query excludes deleted', (await carouselEligible()) === 0);

    await cleanupRestaurant(restaurantId);
    console.log(failures ? `\n${failures} failure(s)` : '\nAll management integration checks passed.');
    process.exit(failures ? 1 : 0);
  } catch (e) {
    console.error(e);
    await cleanupRestaurant(restaurantId).catch(() => undefined);
    process.exit(1);
  }
}

main();