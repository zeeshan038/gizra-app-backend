/**
 * Phase 6 — consumer sponsored carousel + analytics (requires DATABASE_URL + migrations).
 * Run: npm run test:promo-studio-carousel:integration
 */
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import prisma from '../src/config/database';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';
import { buildConsumerPromoStudioCarousel } from '../src/utils/promoStudio/carousel/carouselService';
import { recordCarouselAnalyticsEvent } from '../src/utils/promoStudio/carousel/analyticsService';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const TAG = `carousel6-${Date.now().toString(36)}`;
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

const openTime = new Date(Date.UTC(1970, 0, 1, 0, 0, 0));
const closeTime = new Date(Date.UTC(1970, 0, 1, 23, 59, 0));

async function seedTodaySchedule(restaurantId: number) {
  const day = new Date().getDay();
  const existing = await prisma.restaurant_schedule.findFirst({
    where: { restaurant_id: restaurantId, day: BigInt(day) },
  });
  if (existing) return;
  await prisma.restaurant_schedule.create({
    data: {
      restaurant_id: restaurantId,
      day: BigInt(day),
      opening_time: openTime,
      closing_time: closeTime,
    },
  });
}

async function createActiveCampaign(restaurantId: number, opts?: { pinned?: boolean; expired?: boolean }) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const expires = opts?.expired
    ? new Date(Date.now() - 60_000)
    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  return prisma.promo_studio_campaigns.create({
    data: {
      restaurant_id: BigInt(restaurantId),
      headline: `Head ${suffix}`.slice(0, 35),
      banner_image: `promo-studio/test/${TAG}-${suffix}.png`,
      duration_days: 7,
      status: opts?.expired ? 'active' : 'active',
      credit_reservation_reference: `promo_studio:campaign:${TAG}:${suffix}`,
      approved_at: new Date(),
      starts_at: new Date(),
      expires_at: expires,
      is_pinned: Boolean(opts?.pinned),
    },
  });
}

async function createRestaurant(params: {
  zoneId: number;
  nameSuffix: string;
  active?: boolean;
  paused?: boolean;
}) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const phone = `7${String(Date.now()).slice(-8)}${suffix.slice(0, 2)}`;
  const now = new Date();
  const vendor = await prisma.vendors.create({
    data: {
      f_name: TAG,
      l_name: params.nameSuffix,
      email: `${TAG}-${suffix}@example.com`,
      phone: `9${String(Date.now()).slice(-9)}`,
      password: 'x',
      status: true,
      created_at: now,
      updated_at: now,
    },
  });
  const restaurant = await prisma.restaurants.create({
    data: {
      name: `${TAG} ${params.nameSuffix} ${suffix}`,
      phone,
      vendor_id: Number(vendor.id),
      status: true,
      active: params.active !== false,
      delivery: true,
      zone_id: params.zoneId,
      latitude: '31.528',
      longitude: '35.123',
      created_at: now,
      updated_at: now,
      paused_until: params.paused ? new Date(Date.now() + 3600_000) : null,
      pause_type: params.paused ? 'PAUSE_60' : null,
    },
  });
  const restaurantId = Number(restaurant.id);
  await seedTodaySchedule(restaurantId);
  return restaurantId;
}

async function cleanup() {
  await prisma.promo_studio_carousel_analytics_events.deleteMany({
    where: { event_key: { contains: TAG } },
  });
  const campaigns = await prisma.promo_studio_campaigns.findMany({
    where: { credit_reservation_reference: { contains: TAG } },
    select: { id: true },
  });
  for (const c of campaigns) {
    await prisma.promo_studio_carousel_analytics_events.deleteMany({
      where: { campaign_id: c.id },
    });
  }
  await prisma.promo_studio_campaigns.deleteMany({
    where: { credit_reservation_reference: { contains: TAG } },
  });
  const restaurants = await prisma.restaurants.findMany({
    where: { name: { contains: TAG } },
    select: { id: true, vendor_id: true },
  });
  for (const r of restaurants) {
    await prisma.restaurant_schedule.deleteMany({ where: { restaurant_id: Number(r.id) } });
    await prisma.restaurant_zone.deleteMany({ where: { restaurant_id: Number(r.id) } });
    await prisma.restaurants.delete({ where: { id: r.id } }).catch(() => undefined);
    if (r.vendor_id) {
      await prisma.vendors.delete({ where: { id: BigInt(Number(r.vendor_id)) } }).catch(() => undefined);
    }
  }
}

async function main() {
  const zoneRow = await prisma.zones.findFirst({ where: { status: true }, select: { id: true } });
  assertOk('dev zone exists', Boolean(zoneRow), 'need at least one active zone');
  if (!zoneRow) {
    process.exit(1);
  }
  const zoneId = Number(zoneRow.id);
  const otherZone = await prisma.zones.findFirst({
    where: { status: true, id: { not: zoneRow.id } },
    select: { id: true },
  });
  const otherZoneId = otherZone ? Number(otherZone.id) : zoneId;

  await cleanup();
  await upsertBusinessSettings({
    promo_studio_enabled: '1',
    promo_studio_max_active_banners: '2',
  });

  const openId = await createRestaurant({ zoneId, nameSuffix: 'open' });
  const closedId = await createRestaurant({ zoneId, nameSuffix: 'closed', active: false });
  const pausedId = await createRestaurant({ zoneId, nameSuffix: 'paused', paused: true });
  const wrongZoneId = await createRestaurant({ zoneId: otherZoneId, nameSuffix: 'other-zone' });
  const multiPrimaryWrong = await createRestaurant({ zoneId: otherZoneId, nameSuffix: 'multi' });
  await prisma.restaurant_zone.create({
    data: {
      restaurant_id: multiPrimaryWrong,
      zone_id: Number(zoneId),
      created_at: new Date(),
      updated_at: new Date(),
    },
  });

  const cOpen = await createActiveCampaign(openId);
  await createActiveCampaign(closedId);
  await createActiveCampaign(pausedId);
  await createActiveCampaign(wrongZoneId);
  const cMulti = await createActiveCampaign(multiPrimaryWrong);
  await createActiveCampaign(openId, { expired: true });
  const cPinned = await createActiveCampaign(openId, { pinned: true });
  await createActiveCampaign(openId);
  await createActiveCampaign(openId);

  const carousel = await buildConsumerPromoStudioCarousel({ zoneIds: [zoneId], coords: null });
  assertOk('carousel enabled', carousel.enabled);
  assertOk('rotation cap', carousel.banners.length <= 2, `got ${carousel.banners.length}`);
  const ids = new Set(carousel.banners.map((b) => b.campaign_id));
  assertOk('open restaurant included', ids.has(cOpen.id.toString()));
  await upsertBusinessSettings({ promo_studio_max_active_banners: '15' });
  const wide = await buildConsumerPromoStudioCarousel({ zoneIds: [zoneId], coords: null });
  assertOk(
    'multi-zone secondary included',
    wide.banners.some((b) => b.campaign_id === cMulti.id.toString())
  );
  await upsertBusinessSettings({ promo_studio_max_active_banners: '2' });
  const closedInCarousel = carousel.banners.some((b) => b.restaurant_id === String(closedId));
  assertOk('closed excluded', !closedInCarousel);
  const pausedInCarousel = carousel.banners.some((b) => b.restaurant_id === String(pausedId));
  assertOk('paused excluded', !pausedInCarousel);
  assertOk('pinned first when present', carousel.banners[0]?.campaign_id === cPinned.id.toString());
  assertOk('fields present', Boolean(carousel.banners[0]?.banner_url && carousel.banners[0]?.sponsored_label));

  const orders = new Set<string>();
  for (let i = 0; i < 12; i += 1) {
    const r = await buildConsumerPromoStudioCarousel({ zoneIds: [zoneId], coords: null });
    orders.add(r.banners.map((b) => b.campaign_id).join(','));
  }
  assertOk('shuffle varies', orders.size >= 2, `unique orderings=${orders.size}`);

  await upsertBusinessSettings({ promo_studio_enabled: '0' });
  const disabled = await buildConsumerPromoStudioCarousel({ zoneIds: [zoneId], coords: null });
  assertOk('disabled empty', disabled.banners.length === 0 && !disabled.enabled);
  await upsertBusinessSettings({ promo_studio_enabled: '1' });

  const sessionCarousel = await buildConsumerPromoStudioCarousel({ zoneIds: [zoneId], coords: null });
  const campaignId = Number(sessionCarousel.banners[0]?.campaign_id ?? cOpen.id);
  const imp1 = await recordCarouselAnalyticsEvent({
    event_type: 'impression',
    campaign_id: campaignId,
    carousel_session_token: sessionCarousel.carousel_session_token,
    client_event_id: `${TAG}-imp-1`,
    visible: true,
    zone_ids: [zoneId],
    guest_id: 4242,
  });
  assertOk('impression recorded', imp1.recorded);
  const before = await prisma.promo_studio_campaigns.findUnique({
    where: { id: BigInt(campaignId) },
    select: { impressions_count: true, clicks_count: true },
  });
  const dup = await recordCarouselAnalyticsEvent({
    event_type: 'impression',
    campaign_id: campaignId,
    carousel_session_token: sessionCarousel.carousel_session_token,
    client_event_id: `${TAG}-imp-1`,
    visible: true,
    zone_ids: [zoneId],
  });
  assertOk('duplicate ignored', dup.duplicate && !dup.recorded);
  const afterDup = await prisma.promo_studio_campaigns.findUnique({
    where: { id: BigInt(campaignId) },
    select: { impressions_count: true },
  });
  assertOk(
    'impression count atomic',
    Number(afterDup?.impressions_count) === Number(before?.impressions_count)
  );

  const click = await recordCarouselAnalyticsEvent({
    event_type: 'click',
    campaign_id: campaignId,
    carousel_session_token: sessionCarousel.carousel_session_token,
    client_event_id: `${TAG}-click-1`,
    zone_ids: [zoneId],
  });
  assertOk('click recorded', click.recorded);
  const forged = await recordCarouselAnalyticsEvent({
    event_type: 'click',
    campaign_id: campaignId,
    carousel_session_token: 'bad.token',
    client_event_id: `${TAG}-forged`,
    zone_ids: [zoneId],
  });
  assertOk('forged session rejected', !forged.recorded && forged.reason === 'invalid_carousel_session');

  const noVisible = await recordCarouselAnalyticsEvent({
    event_type: 'impression',
    campaign_id: campaignId,
    carousel_session_token: sessionCarousel.carousel_session_token,
    client_event_id: `${TAG}-novis`,
    visible: false,
    zone_ids: [zoneId],
  });
  assertOk('impression requires visible', noVisible.reason === 'impressions_require_visible_true');

  await cleanup();
  console.log(failures ? `\nFAILED (${failures})` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});