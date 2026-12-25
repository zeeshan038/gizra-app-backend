/**
 * Promo Studio banner — integration (mock compositor, requires DATABASE_URL + phase 3 migration).
 * Run: PROMO_STUDIO_BANNER_MOCK=1 npm run test:promo-studio-banner:integration
 */
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import prisma from '../src/config/database';
import { createVendorDraftCampaign } from '../src/utils/promoStudio/campaignService';
import {
  generateDraftCampaignBanner,
  getDraftBannerPreview,
  setDraftCampaignDishFromFood,
  setDraftCampaignDishUpload,
  updateDraftCampaignHeadline,
} from '../src/utils/promoStudio/banner/bannerGenerationService';

dotenv.config({ path: path.join(__dirname, '..', '.env') });
process.env.PROMO_STUDIO_BANNER_MOCK = '1';

const TAG = `promo-ban-${Date.now().toString(36)}`;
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
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const vendor = await tx.vendors.create({
      data: {
        f_name: TAG,
        l_name: 'banner-test',
        email: `${TAG}-${suffix}@example.com`,
        phone: `9${String(Date.now()).slice(-9)}`,
        password: 'x',
        status: true,
        created_at: now,
        updated_at: now,
      },
    });
    const restaurant = await tx.restaurants.create({
      data: {
        name: `${TAG} Cafe`,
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

async function cleanup(restaurantId: number) {
  await prisma.promo_studio_banner_generations.deleteMany({
    where: { restaurant_id: BigInt(restaurantId) },
  });
  await prisma.food.deleteMany({ where: { restaurant_id: restaurantId } });
  await prisma.promo_studio_campaigns.deleteMany({ where: { restaurant_id: BigInt(restaurantId) } });
  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { vendor_id: true },
  });
  await prisma.restaurants.delete({ where: { id: BigInt(restaurantId) } }).catch(() => undefined);
  if (restaurant?.vendor_id != null) {
    await prisma.vendors.delete({ where: { id: BigInt(Number(restaurant.vendor_id)) } }).catch(() => undefined);
  }
}

async function main() {
  const { restaurantId } = await createFixtureRestaurant();
  try {
    const draft = await createVendorDraftCampaign({
      restaurantId,
      headline: 'מבצע השבוע',
    });
    const campaignId = draft.id;

    const jpeg = await sharp({
      create: { width: 400, height: 400, channels: 3, background: { r: 200, g: 120, b: 40 } },
    })
      .jpeg()
      .toBuffer();

    const product = await prisma.food.create({ data: { name: TAG, price: 10, restaurant_id: restaurantId, status: true } });
    await setDraftCampaignDishFromFood({ restaurantId, campaignId, foodId: Number(product.id) });
    await setDraftCampaignDishUpload({
      restaurantId,
      campaignId,
      buffer: jpeg,
      mimetype: 'image/jpeg',
      originalName: 'dish.jpg',
    });

    const previewBefore = await getDraftBannerPreview(restaurantId, campaignId);
    assertOk('preview can generate', previewBefore.preview.can_generate);
    assertOk('preview sponsored RTL', previewBefore.preview.sponsored_label === 'ממומן');

    const generated = await generateDraftCampaignBanner({
      restaurantId,
      campaignId,
      regenerate: false,
    });
    assertOk('banner stored', Boolean(generated.campaign.banner_image));
    assertOk('mock model', generated.generation.model === 'mock-compositor');
    assertOk('headline preserved', generated.campaign.headline === 'מבצע השבוע');

    const credits = await prisma.restaurant_ad_credit_accounts.findUnique({
      where: { restaurant_id: BigInt(restaurantId) },
    });
    assertOk('no credit account mutation from banner gen', credits == null);

    await updateDraftCampaignHeadline({
      restaurantId,
      campaignId,
      headline: 'New headline',
    });

    const regen = await generateDraftCampaignBanner({
      restaurantId,
      campaignId,
      regenerate: true,
    });
    assertOk('regenerate ok', regen.generation.model === 'mock-compositor');
  } finally {
    await cleanup(restaurantId);
  }

  if (failures > 0) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log('\nAll promo-studio banner integration tests passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());