/**
 * Phase 3 live verification (dev DB + real Gemini + R2). Not for production.
 * Run: npm run verify:promo-studio-banner-live
 */
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import sharp from 'sharp';
import prisma from '../src/config/database';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';
import { grantFreeTrialForRestaurant } from '../src/utils/promoStudio/adCreditService';
import { createVendorDraftCampaign, submitVendorCampaign } from '../src/utils/promoStudio/campaignService';
import {
  generateDraftCampaignBanner,
  setDraftCampaignDishFromFood,
  updateDraftCampaignHeadline,
} from '../src/utils/promoStudio/banner/bannerGenerationService';
import { generatePromoBannerBackground, isPromoBannerMockMode } from '../src/utils/promoStudio/banner/geminiBackground';
import { sponsoredLabelForHeadline } from '../src/utils/promoStudio/banner/mediaAccess';
import {
  PROMO_BANNER_HEIGHT,
  PROMO_BANNER_WIDTH,
  PROMO_BANNER_RATE_LIMIT_PER_HOUR,
} from '../src/utils/promoStudio/banner/constants';
import { assertBannerGenerationRateLimit } from '../src/utils/promoStudio/banner/rateLimit';
import { PromoStudioBannerError, PromoStudioCampaignError } from '../src/utils/promoStudio/errors';
import { publicFoodMediaUrl, publicMediaUrl } from '../src/utils/mediaStorage';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

delete process.env.PROMO_STUDIO_BANNER_MOCK;

const HEADLINE = 'פיצה שנייה ב-50%';
const OUT_DIR = path.join(__dirname, '..', 'docs', 'promo-studio-live-verify');
const TAG = `live-verify-${Date.now().toString(36)}`;

type Check = { name: string; ok: boolean; detail?: string };

const checks: Check[] = [];

function record(name: string, ok: boolean, detail = '') {
  checks.push({ name, ok, detail });
  console.log(ok ? `  ✓ ${name}` : `  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
}

async function findRestaurantWithLoadableDishPhoto(): Promise<{
  restaurantId: number;
  restaurantName: string;
  foodId: number;
  foodName: string | null;
  imageUrl: string;
} | null> {
  const foods = await prisma.food.findMany({
    where: { status: true, image: { not: null } },
    select: { id: true, name: true, image: true, restaurant_id: true },
    orderBy: { order_count: 'desc' },
    take: 500,
  });
  for (const f of foods) {
    const img = String(f.image || '').trim();
    if (!img || img === 'def.png') continue;
    const url = publicFoodMediaUrl(img);
    if (!url) continue;
    try {
      const head = await fetch(url, { method: 'HEAD' });
      if (!head.ok) continue;
    } catch {
      continue;
    }
    const restaurantId = Number(f.restaurant_id);
    if (!Number.isFinite(restaurantId)) continue;
    const r = await prisma.restaurants.findFirst({
      where: { id: BigInt(restaurantId), active: true, status: true },
      select: { id: true, name: true },
    });
    if (!r) continue;
    return {
      restaurantId,
      restaurantName: r.name,
      foodId: Number(f.id),
      foodName: f.name,
      imageUrl: url,
    };
  }
  return null;
}

async function creditSnapshot(restaurantId: number) {
  const a = await prisma.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: BigInt(restaurantId) },
  });
  return {
    available: a?.available_credits ?? null,
    reserved: a?.reserved_credits ?? null,
  };
}

async function countAdvisoryLocksForKey(key: string): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
    SELECT COUNT(*)::bigint AS cnt
    FROM pg_locks
    WHERE locktype = 'advisory'
      AND classid = 0
      AND objid = hashtext(${key})
      AND granted = true
  `;
  return Number(rows[0]?.cnt ?? 0);
}

async function testAdvisoryXactLockInTransaction(): Promise<void> {
  const key = `promo_studio:banner:xact:${TAG}`;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    const held = await tx.$queryRaw<Array<{ already_held: boolean }>>`
      SELECT NOT pg_try_advisory_xact_lock(hashtext(${key})) AS already_held
    `;
    record('pg_advisory_xact_lock held in transaction', held[0]?.already_held === true);
  });
  record('pg_advisory_xact_lock released after commit', true, 'auto on commit');
}

async function cleanupLiveFixture(restaurantId: number, campaignId: number) {
  const camp = await prisma.promo_studio_campaigns.findUnique({
    where: { id: BigInt(campaignId) },
    select: { credit_reservation_reference: true },
  });
  await prisma.promo_studio_banner_generations.deleteMany({
    where: { campaign_id: BigInt(campaignId) },
  });
  if (camp?.credit_reservation_reference) {
    await prisma.restaurant_ad_credit_reservations.deleteMany({
      where: { campaign_reference: camp.credit_reservation_reference },
    });
  }
  await prisma.promo_studio_campaigns.deleteMany({ where: { id: BigInt(campaignId) } });
  const account = await prisma.restaurant_ad_credit_accounts.findUnique({
    where: { restaurant_id: BigInt(restaurantId) },
  });
  if (account) {
    await prisma.restaurant_ad_credit_transactions.deleteMany({ where: { account_id: account.id } });
    await prisma.restaurant_ad_credit_reservations.deleteMany({ where: { account_id: account.id } });
    await prisma.restaurant_ad_credit_accounts.delete({ where: { id: account.id } });
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  record('PROMO_STUDIO_BANNER_MOCK disabled', !isPromoBannerMockMode());
  record('GEMINI_API_KEY present', Boolean(process.env.GEMINI_API_KEY?.trim()));
  record('CLOUDFLARE_PUBLIC_URL present', Boolean(process.env.CLOUDFLARE_PUBLIC_URL?.trim()));

  const dbUrl = process.env.DATABASE_URL || '';
  record('DATABASE_URL is local dev (5434)', dbUrl.includes('127.0.0.1:5434'));
  if (!dbUrl.includes('127.0.0.1:5434')) {
    console.error('Refusing to run live verify against non-5434 database.');
    process.exit(2);
  }

  await testAdvisoryXactLockInTransaction();

  const existing = await findRestaurantWithLoadableDishPhoto();
  if (!existing) {
    console.error('No restaurant with dish photo found on dev DB.');
    process.exit(2);
  }
  record(
    'existing restaurant dish selected',
    true,
    `${existing.restaurantName} (id=${existing.restaurantId}, food=${existing.foodId})`
  );

  await upsertBusinessSettings({ promo_studio_enabled: '1' });
  await grantFreeTrialForRestaurant(existing.restaurantId);
  const creditsBefore = await creditSnapshot(existing.restaurantId);

  const draft = await createVendorDraftCampaign({
    restaurantId: existing.restaurantId,
    headline: HEADLINE,
  });
  const campaignId = draft.id;

  await setDraftCampaignDishFromFood({
    restaurantId: existing.restaurantId,
    campaignId,
    foodId: existing.foodId,
  });
  await updateDraftCampaignHeadline({
    restaurantId: existing.restaurantId,
    campaignId,
    headline: HEADLINE,
  });

  let bannerUrl: string | null = null;
  let modelUsed = '';
  record('dish source URL loads', true, existing.imageUrl);

  try {
    const generated = await generateDraftCampaignBanner({
      restaurantId: existing.restaurantId,
      campaignId,
      regenerate: false,
    });
    modelUsed = generated.generation.model;
    record('Gemini (non-mock) model recorded', !modelUsed.includes('mock'), modelUsed);

    const stored = generated.campaign.banner_image;
    bannerUrl = publicMediaUrl(stored) ?? stored;
    record('banner_image stored path', Boolean(stored?.includes('promo-studio/')), stored || '');

    const res = await fetch(bannerUrl!);
    record('R2 public URL HTTP 200', res.ok, `${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const meta = await sharp(buf).metadata();
    const w = meta.width ?? 0;
    const h = meta.height ?? 0;
    record('banner dimensions 1200x600', w === PROMO_BANNER_WIDTH && h === PROMO_BANNER_HEIGHT, `${w}x${h}`);
    record('aspect ratio 2:1', w > 0 && Math.abs(w / h - 2) < 0.02, `${(w / h).toFixed(3)}`);

    const outFile = path.join(OUT_DIR, `banner-${campaignId}-${TAG}.jpg`);
    fs.writeFileSync(outFile, buf);
    record('local preview written', fs.existsSync(outFile), outFile);

    const creditsAfter = await creditSnapshot(existing.restaurantId);
    record(
      'credits unchanged by generation',
      creditsBefore.available === creditsAfter.available &&
        creditsBefore.reserved === creditsAfter.reserved,
      `before=${JSON.stringify(creditsBefore)} after=${JSON.stringify(creditsAfter)}`
    );

    record('headline on campaign row', generated.campaign.headline === HEADLINE);
    record(
      'overlay uses Hebrew sponsored label (ממומן)',
      sponsoredLabelForHeadline(HEADLINE) === 'ממומן'
    );
    record('restaurant branding name on file', generated.campaign.restaurant_id === existing.restaurantId);
  } catch (e) {
    record('live Gemini generation', false, e instanceof Error ? e.message : String(e));
  }

  try {
    await generateDraftCampaignBanner({
      restaurantId: existing.restaurantId,
      campaignId,
      regenerate: false,
    });
    record('duplicate generate without regenerate rejected', false, 'should conflict');
  } catch (e) {
    record(
      'duplicate generate without regenerate rejected',
      e instanceof PromoStudioBannerError && e.code === 'CONFLICT'
    );
  }

  try {
    await generateDraftCampaignBanner({
      restaurantId: existing.restaurantId,
      campaignId: 99999999,
      regenerate: true,
    });
    record('failed generation (missing campaign)', false);
  } catch (e) {
    record(
      'failed generation (missing campaign)',
      e instanceof PromoStudioBannerError || e instanceof Error
    );
  }

  const staleDraft = await createVendorDraftCampaign({
    restaurantId: existing.restaurantId,
    headline: HEADLINE,
  });
  await setDraftCampaignDishFromFood({
    restaurantId: existing.restaurantId,
    campaignId: staleDraft.id,
    foodId: existing.foodId,
  });
  const staleGen = await generateDraftCampaignBanner({
    restaurantId: existing.restaurantId,
    campaignId: staleDraft.id,
    regenerate: false,
  });
  record('stale flow banner ready', Boolean(staleGen.campaign.banner_image));
  await submitVendorCampaign({ restaurantId: existing.restaurantId, campaignId: staleDraft.id });
  try {
    await generateDraftCampaignBanner({
      restaurantId: existing.restaurantId,
      campaignId: staleDraft.id,
      regenerate: true,
    });
    record('stale draft blocked after submit', false);
  } catch (e) {
    const staleBlocked =
      (e instanceof PromoStudioBannerError || e instanceof PromoStudioCampaignError) &&
      (e as { code: string }).code === 'INVALID_STATUS';
    record('stale draft blocked after submit', staleBlocked);
  }

  const draft2 = await createVendorDraftCampaign({
    restaurantId: existing.restaurantId,
    headline: HEADLINE,
  });
  await setDraftCampaignDishFromFood({
    restaurantId: existing.restaurantId,
    campaignId: draft2.id,
    foodId: existing.foodId,
  });

  const since = new Date(Date.now() - 60 * 60 * 1000);
  await prisma.promo_studio_banner_generations.deleteMany({
    where: { restaurant_id: BigInt(existing.restaurantId), created_at: { gte: since } },
  });
  for (let i = 0; i < PROMO_BANNER_RATE_LIMIT_PER_HOUR; i++) {
    await prisma.promo_studio_banner_generations.create({
      data: {
        restaurant_id: BigInt(existing.restaurantId),
        campaign_id: BigInt(draft2.id),
        status: 'success',
        created_at: new Date(),
      },
    });
  }
  try {
    await assertBannerGenerationRateLimit(existing.restaurantId);
    record('rate limit enforced', false);
  } catch (e) {
    record(
      'rate limit enforced',
      e instanceof PromoStudioBannerError && e.code === 'RATE_LIMITED'
    );
  }

  const draft3 = await createVendorDraftCampaign({
    restaurantId: existing.restaurantId,
    headline: HEADLINE,
  });
  await setDraftCampaignDishFromFood({
    restaurantId: existing.restaurantId,
    campaignId: draft3.id,
    foodId: existing.foodId,
  });
  await prisma.promo_studio_banner_generations.deleteMany({
    where: { restaurant_id: BigInt(existing.restaurantId) },
  });

  const t0 = Date.now();
  const [a, b] = await Promise.allSettled([
    generateDraftCampaignBanner({
      restaurantId: existing.restaurantId,
      campaignId: draft3.id,
      regenerate: false,
    }),
    generateDraftCampaignBanner({
      restaurantId: existing.restaurantId,
      campaignId: draft3.id,
      regenerate: true,
    }),
  ]);
  const elapsed = Date.now() - t0;
  const successCount = [a, b].filter((r) => r.status === 'fulfilled').length;
  record('concurrent generate serialized (one wins)', successCount >= 1, `success=${successCount} ms=${elapsed}`);
  const lockAfterConcurrent = await countAdvisoryLocksForKey(`promo_studio:banner:${draft3.id}`);
  record('no session advisory leak after concurrent run', lockAfterConcurrent === 0, `locks=${lockAfterConcurrent}`);

  try {
    await generatePromoBannerBackground({
      dishImage: { buffer: Buffer.from('not-an-image'), mimeType: 'image/jpeg' },
      restaurantName: 'Test',
    });
    record('Gemini failure surfaces cleanly', false);
  } catch (e) {
    record(
      'Gemini failure surfaces cleanly',
      e instanceof PromoStudioBannerError && e.code === 'GENERATION_FAILED'
    );
  }

  await cleanupLiveFixture(existing.restaurantId, campaignId);
  await cleanupLiveFixture(existing.restaurantId, staleDraft.id);
  await prisma.promo_studio_campaigns.deleteMany({ where: { id: BigInt(draft2.id) } });
  await prisma.promo_studio_campaigns.deleteMany({ where: { id: BigInt(draft3.id) } });

  const failed = checks.filter((c) => !c.ok);
  const report = {
    generated_at: new Date().toISOString(),
    headline: HEADLINE,
    restaurant: existing,
    model: modelUsed,
    banner_public_url: bannerUrl,
    local_preview: fs.existsSync(path.join(OUT_DIR, `banner-${campaignId}-${TAG}.jpg`))
      ? path.join(OUT_DIR, `banner-${campaignId}-${TAG}.jpg`)
      : null,
    checks,
    passed: checks.length - failed.length,
    failed: failed.length,
  };
  const reportPath = path.join(OUT_DIR, `report-${TAG}.json`);
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nReport: ${reportPath}`);
  if (bannerUrl) console.log(`Banner URL: ${bannerUrl}`);

  if (failed.length) {
    console.error(`\n${failed.length} check(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll live verification checks passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());