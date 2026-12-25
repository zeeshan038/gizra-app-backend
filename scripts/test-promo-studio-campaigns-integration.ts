/**
 * Promo Studio campaigns — integration (requires DATABASE_URL + phase 1 & 2 migrations).
 * Run: npm run test:promo-studio-campaigns:integration
 */
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import prisma from '../src/config/database';
import { grantFreeTrialForRestaurant } from '../src/utils/promoStudio/adCreditService';
import {
  approveAdminCampaign,
  createVendorDraftCampaign,
  expireDuePromoStudioCampaigns,
  getVendorCampaign,
  rejectAdminCampaign,
  submitVendorCampaign,
} from '../src/utils/promoStudio/campaignService';
import { updateDraftCampaignText } from '../src/utils/promoStudio/banner/bannerGenerationService';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const TAG = `promo-camp-${Date.now().toString(36)}`;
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
        l_name: 'camp-test',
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
        created_at: now,
        updated_at: now,
      },
    });
    return { restaurantId: Number(restaurant.id) };
  });
}

async function cleanupCampaignData(campaignId: number) {
  await prisma.promo_studio_campaigns
    .deleteMany({ where: { id: BigInt(campaignId) } })
    .catch(() => undefined);
}

async function cleanupRestaurant(restaurantId: number) {
  await prisma.promo_studio_campaigns.deleteMany({ where: { restaurant_id: BigInt(restaurantId) } });
  await prisma.food.deleteMany({ where: { restaurant_id: restaurantId } });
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

  const { restaurantId } = await createFixtureRestaurant();
  await grantFreeTrialForRestaurant(restaurantId);
  const product = await prisma.food.create({ data: { name: TAG, price: 10, restaurant_id: restaurantId, status: true } });

  let campaignId = 0;
  try {
    const draft = await createVendorDraftCampaign({
      restaurantId,
      headline: 'Test headline',
    });
    campaignId = draft.id;
    assertOk('draft created', draft.status === 'draft', String(draft.status));
    await prisma.promo_studio_campaigns.update({
      where: { id: BigInt(campaignId) },
      data: {
        menu_food_id: product.id,
        dish_image: `promo-studio/restaurants/${restaurantId}/campaigns/${campaignId}/dish/test.jpg`,
        banner_image: `promo-studio/restaurants/${restaurantId}/campaigns/${campaignId}/banners/test.jpg`,
      },
    });

    await updateDraftCampaignText({
      restaurantId,
      campaignId,
      patch: { headline: 'Updated headline' },
    });
    const redrawn = await getVendorCampaign(restaurantId, campaignId);
    assertOk('draft banner without background is dropped on text change', redrawn.banner_image === null);
    await prisma.promo_studio_campaigns.update({
      where: { id: BigInt(campaignId) },
      data: { banner_image: `promo-studio/restaurants/${restaurantId}/campaigns/${campaignId}/banners/test.jpg` },
    });
    const updated = await getVendorCampaign(restaurantId, campaignId);
    assertOk('draft updated', updated.headline === 'Updated headline');

    const submit1 = await submitVendorCampaign({ restaurantId, campaignId });
    assertOk('submit pending', submit1.campaign.status === 'pending');
    assertOk('notify payload once', submit1.admin_notify != null);
    assertOk('reserved credit id set', submit1.campaign.credit_reservation_id != null);

    const submit2 = await submitVendorCampaign({ restaurantId, campaignId });
    assertOk('submit idempotent status', submit2.campaign.status === 'pending');
    assertOk('submit idempotent no duplicate notify', submit2.admin_notify == null);

    const accountAfterReserve = await prisma.restaurant_ad_credit_accounts.findUnique({
      where: { restaurant_id: BigInt(restaurantId) },
    });
    assertOk('1 credit reserved', accountAfterReserve?.reserved_credits === 1);
    assertOk(
      'available reduced',
      (accountAfterReserve?.available_credits ?? 0) < 2
    );

    const approved = await approveAdminCampaign({ campaignId, adminId: 1 });
    assertOk('approved active', approved.status === 'active' && approved.is_live);
    assertOk('starts_at set', approved.starts_at != null);
    assertOk('expires_at set', approved.expires_at != null);

    const accountAfterConsume = await prisma.restaurant_ad_credit_accounts.findUnique({
      where: { restaurant_id: BigInt(restaurantId) },
    });
    assertOk('reserved cleared after approve', accountAfterConsume?.reserved_credits === 0);

    const approve2 = await approveAdminCampaign({ campaignId, adminId: 1 });
    assertOk('approve idempotent', approve2.status === 'active');

    await prisma.promo_studio_campaigns.update({
      where: { id: BigInt(campaignId) },
      data: { expires_at: new Date(Date.now() - 1000), updated_at: new Date() },
    });
    const expiredCount = await expireDuePromoStudioCampaigns();
    assertOk('expiry worker flips status', expiredCount >= 1);
    const expiredRow = await getVendorCampaign(restaurantId, campaignId);
    assertOk('campaign expired in db', expiredRow.status === 'expired');

    await cleanupCampaignData(campaignId);
    campaignId = 0;

    const draft2 = await createVendorDraftCampaign({
      restaurantId,
      headline: 'Reject flow',
    });
    await prisma.promo_studio_campaigns.update({
      where: { id: BigInt(draft2.id) },
      data: {
        menu_food_id: product.id,
        dish_image: `promo-studio/restaurants/${restaurantId}/campaigns/${draft2.id}/dish/test.jpg`,
        banner_image: `promo-studio/restaurants/${restaurantId}/campaigns/${draft2.id}/banners/test.jpg`,
      },
    });
    campaignId = draft2.id;
    await submitVendorCampaign({ restaurantId, campaignId });
    const rejected = await rejectAdminCampaign({
      campaignId,
      adminId: 1,
      reason: 'Not acceptable',
    });
    assertOk('rejected', rejected.status === 'rejected');
    const accountAfterReject = await prisma.restaurant_ad_credit_accounts.findUnique({
      where: { restaurant_id: BigInt(restaurantId) },
    });
    assertOk('credit released on reject', accountAfterReject?.reserved_credits === 0);

    assertOk('reject reason stored', rejected.rejection_reason === 'Not acceptable');
  } finally {
    if (campaignId) await cleanupCampaignData(campaignId);
    await cleanupRestaurant(restaurantId);
  }

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log('\nAll promo-studio campaign integration tests passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());