/**
 * Product banners, manual upload, multilingual text and discount safety.
 * Requires DATABASE_URL + migration 20261225120000. Media and Gemini are mocked by the preload.
 * Run: npm run test:promo-studio-product-banners:integration
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { media } from './promo-studio-media-preload';
import prisma from '../src/config/database';
import { grantFreeTrialForRestaurant } from '../src/utils/promoStudio/adCreditService';
import {
  approveAdminCampaign,
  createVendorDraftCampaign,
  getVendorCampaign,
  submitVendorCampaign,
} from '../src/utils/promoStudio/campaignService';
import { withdrawVendorCampaign } from '../src/utils/promoStudio/campaignManagementService';
import {
  generateDraftCampaignBanner,
  getDraftBannerPreview,
  setDraftCampaignBannerUpload,
  setDraftCampaignDishFromFood,
  setDraftCampaignDishUpload,
  updateDraftCampaignText,
} from '../src/utils/promoStudio/banner/bannerGenerationService';
import { buildConsumerPromoStudioCarousel } from '../src/utils/promoStudio/carousel/carouselService';
import { composePromoBanner, composeUploadedBanner } from '../src/utils/promoStudio/banner/textOverlay';
import {
  campaignDiscountClaim,
  campaignDiscountStatus,
  currentProductDiscount,
  detectDiscountClaim,
  discountClaimProblem,
} from '../src/utils/promoStudio/productDiscount';
import { productDiscountAmount } from '../src/controllers/consumer/placeOrderLogic';
import { upsertBusinessSettings } from '../src/utils/admin/businessSetup/store';

const TAG = `prodban-${Date.now().toString(36)}`;
let failures = 0;
function assertOk(name: string, ok: boolean, detail = '') {
  console.log(ok ? `  ✓ ${name}` : `  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}
async function rejects(name: string, fn: () => Promise<unknown>, match: RegExp) {
  try {
    await fn();
    assertOk(name, false, 'did not throw');
  } catch (e) {
    assertOk(name, match.test((e as Error).message), (e as Error).message);
  }
}

const solid = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();

/** Bright-pixel bounding box of a region, i.e. where white text was painted. */
async function inkBox(jpeg: Buffer, x0: number, x1: number, y0: number, y1: number) {
  const { data, info } = await sharp(jpeg).greyscale().raw().toBuffer({ resolveWithObject: true });
  let minX = Infinity;
  let maxX = -1;
  for (let y = y0; y < y1; y += 1)
    for (let x = x0; x < x1; x += 1)
      if (data[(y * info.width + x) * info.channels] > 200) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
  return { minX, maxX };
}

async function renderChecks() {
  console.log('Rendering');
  const out = process.env.PROMO_TEST_RENDER_DIR;
  const background = await solid(1376, 768, '#3a2a20');
  const productPhoto = await solid(800, 600, '#c02020');
  const long = {
    en: ['WWWWW WWWWW WWWWWW WWWWWW WWWWWW WWW', 'Slow roasted for eight hours & served with fresh pita bread', 'Valid at participating branches only'],
    he: ['שווארמה חמה וטעימה ישר מהגריל אליכם', 'מוגש עם פיתה טרייה, חומוס, סלט Coleslaw וצ׳יפס ב-100% טעם', 'בתוקף עד 31/12 בסניפים המשתתפים'],
    ur: ['گرم گرم شوارما آج ہی آرڈر کریں ٹھیک', 'تازہ روٹی، سلاد اور چٹنی کے ساتھ بہترین ذائقہ پائیں', 'صرف منتخب برانچوں پر دستیاب ہے'],
  } as const;
  for (const language of ['en', 'he', 'ur'] as const) {
    const [headline, supportingText, footerText] = long[language];
    const jpeg = await composePromoBanner({
      background,
      productPhoto,
      text: { language, headline, supportingText, footerText, restaurantName: 'Pita Bar' },
    });
    if (out) fs.writeFileSync(path.join(out, `banner-${language}.jpg`), jpeg);
    const meta = await sharp(jpeg).metadata();
    const rtl = language !== 'en';
    const box = await inkBox(jpeg, rtl ? 616 : 0, rtl ? 1200 : 584, 84, 600);
    assertOk(`${language}: 1200x600`, meta.width === 1200 && meta.height === 600);
    assertOk(
      `${language}: longest text stays between the margin and the photo`,
      rtl
        ? box.maxX <= 1158 && box.maxX >= 1120 && box.minX >= 632
        : box.minX >= 42 && box.minX <= 80 && box.maxX <= 568,
      JSON.stringify(box)
    );
    const patch = await sharp(jpeg)
      .extract({ left: rtl ? 280 : 900, top: 290, width: 10, height: 10 })
      .png()
      .toBuffer();
    const px = await sharp(patch).stats();
    assertOk(
      `${language}: product photo pixels unchanged`,
      Math.abs(px.channels[0].mean - 0xc0) < 6 && Math.abs(px.channels[1].mean - 0x20) < 6
    );
  }
  const square = await composeUploadedBanner(await solid(900, 900, '#ffffff'), 'he');
  const m = await sharp(square).metadata();
  assertOk('square upload normalised without cropping', m.width === 1200 && m.height === 600);
}

function claimChecks() {
  console.log('Discount wording');
  const pct = { type: 'percent' as const, value: 20, original_price: 50, discounted_price: 40 };
  const problem = (t: string, d: typeof pct | null = pct) =>
    discountClaimProblem(detectDiscountClaim([t]), d);
  assertOk('20% matches', problem('20% off today') === null);
  assertOk('Hebrew 20% matches', problem('20% הנחה') === null);
  assertOk('Urdu digits match', problem('۲۰٪ رعایت') === null);
  assertOk('50% rejected', problem('50% off') !== null);
  assertOk('bare 50% rejected', problem('-50%') !== null);
  assertOk('claim without discount rejected', problem('הנחה ענקית', null) !== null);
  assertOk('Urdu claim without discount rejected', problem('زبردست رعایت', null) !== null);
  assertOk('real reduction amount ok', problem('Save ₪10') === null);
  assertOk('wrong amount rejected', problem('Save ₪25') !== null);
  assertOk('neutral text ok', problem('Fresh every day off the grill', null) === null);
  assertOk('100% beef ok', problem('100% beef', null) === null);
  for (const text of ['50 percent off', 'Half price today', '50 אחוז הנחה', 'חצי מחיר', '۵۰ فیصد رعایت', 'آدھی قیمت', 'Buy 1 get 1 free', '1+1', '25 off']) {
    assertOk(`rejected: ${text}`, problem(text) !== null);
  }
  for (const text of ['20 percent off', '20 אחוז הנחה', '۲۰ فیصد رعایت', 'Gluten free', 'Orders over ₪100']) {
    assertOk(`accepted: ${text}`, problem(text) === null);
  }
  const statusAt = (headline: string, price: number) =>
    campaignDiscountStatus(
      { headline, supporting_text: null, footer_text: null, claimed_discount_type: 'percent', claimed_discount_value: 20 } as never,
      currentProductDiscount({ price, discount: 20, discount_type: 'percent' } as never)
    );
  assertOk('price change makes "Save ₪10" stale', statusAt('Save ₪10', 50) === 'valid' && statusAt('Save ₪10', 60) === 'stale');
  assertOk('price change makes "Now ₪40" stale', statusAt('Now ₪40', 50) === 'valid' && statusAt('Now ₪40', 60) === 'stale');
  assertOk('price change keeps "20% off" valid', statusAt('20% off', 60) === 'valid');
  const priced = { headline: 'Now ₪40', supporting_text: null, footer_text: null, banner_source: 'ai', banner_mentions_discount: false };
  assertOk('discounted price counts as a claim', campaignDiscountClaim(priced, currentProductDiscount({ price: 50, discount: 20, discount_type: 'percent' } as never)).claimed);
}

async function fixture(zoneId: number) {
  const now = new Date();
  const suffix = crypto.randomUUID().slice(0, 8);
  const vendor = await prisma.vendors.create({
    data: {
      f_name: TAG, l_name: 'x', email: `${TAG}-${suffix}@example.com`,
      phone: `9${String(Date.now()).slice(-9)}`, password: 'x', status: true,
      created_at: now, updated_at: now,
    },
  });
  const restaurant = await prisma.restaurants.create({
    data: {
      name: `${TAG} ${suffix}`, phone: `8${String(Date.now()).slice(-8)}`,
      vendor_id: Number(vendor.id), status: true, active: true, delivery: true, zone_id: zoneId,
      latitude: '31.528', longitude: '35.123', created_at: now, updated_at: now,
    },
  });
  const id = Number(restaurant.id);
  for (let day = 0; day < 7; day += 1) {
    await prisma.restaurant_schedule.create({
      data: {
        restaurant_id: id, day: BigInt(day),
        opening_time: new Date(Date.UTC(1970, 0, 1, 0, 0)),
        closing_time: new Date(Date.UTC(1970, 0, 1, 23, 59)),
      },
    });
  }
  await grantFreeTrialForRestaurant(id);
  await prisma.restaurant_ad_credit_accounts.update({
    where: { restaurant_id: restaurant.id },
    data: { available_credits: 10 },
  });
  return id;
}

async function main() {
  await renderChecks();
  claimChecks();

  const zone = await prisma.zones.findFirstOrThrow({ where: { status: true } });
  const zoneId = Number(zone.id);
  await upsertBusinessSettings({ promo_studio_enabled: '1', promo_studio_max_active_banners: '500' });
  const restaurantId = await fixture(zoneId);
  const otherRestaurantId = await fixture(zoneId);
  media.set('product/dish.jpg', await solid(600, 600, '#c08020'));
  const newFood = (rid: number, extra = {}) =>
    prisma.food.create({
      data: { name: TAG, price: 50, restaurant_id: rid, image: 'dish.jpg', status: true, ...extra },
    });
  const food = await newFood(restaurantId, { discount: 20, discount_type: 'percent' });
  const plain = await newFood(restaurantId, { image: null });
  const foreign = await newFood(otherRestaurantId);
  const credits = () =>
    prisma.restaurant_ad_credit_accounts.findUniqueOrThrow({
      where: { restaurant_id: BigInt(restaurantId) },
    });
  const carousel = async (id: number) =>
    (await buildConsumerPromoStudioCarousel({ zoneIds: [zoneId], coords: null })).banners.find(
      (b) => b.campaign_id === id
    );
  const ref = { restaurantId } as const;

  console.log('AI banner');
  const ai = await createVendorDraftCampaign({ ...ref, headline: '20% הנחה', language: 'he' });
  const aiRef = { ...ref, campaignId: ai.id };
  await rejects('generate requires a product', () => generateDraftCampaignBanner(aiRef), /menu product/);
  await rejects(
    'product of another restaurant rejected',
    () => setDraftCampaignDishFromFood({ ...aiRef, foodId: Number(foreign.id) }),
    /not found/
  );
  await setDraftCampaignDishFromFood({ ...aiRef, foodId: Number(food.id) });
  const gen = await generateDraftCampaignBanner(aiRef);
  assertOk('AI banner stored', gen.campaign.banner_source === 'ai' && Boolean(gen.campaign.banner_image));
  const edited = await updateDraftCampaignText({ ...aiRef, patch: { supporting_text: 'טעים' } });
  assertOk(
    'text edit redraws the banner',
    edited.banner_image !== gen.campaign.banner_image && Boolean(edited.banner_image)
  );
  const same = await updateDraftCampaignText({ ...aiRef, patch: { supporting_text: 'טעים', duration_days: 5 } });
  assertOk('unchanged text keeps the banner', same.banner_image === edited.banner_image);
  const custom = await setDraftCampaignDishUpload({
    ...aiRef, buffer: await solid(500, 500, '#208020'), mimetype: 'image/jpeg', originalName: 'a.jpg',
  });
  assertOk('custom photo keeps product_id', custom.product_id === Number(food.id));
  assertOk('new photo invalidates old AI banner', custom.banner_image === null);
  await rejects('submit without banner', () => submitVendorCampaign(aiRef), /banner image/);
  await generateDraftCampaignBanner(aiRef);

  console.log('Late generation cannot change a submitted campaign');
  const late = generateDraftCampaignBanner({ ...aiRef, regenerate: true }).then(
    () => 'saved',
    (e: Error) => e.message
  );
  const submitted = await submitVendorCampaign(aiRef);
  assertOk('in-flight generation rejected', /draft/i.test(await late), await late);
  assertOk(
    'submitted banner untouched',
    (await getVendorCampaign(restaurantId, ai.id)).banner_image === submitted.campaign.banner_image
  );
  assertOk('one credit reserved', (await credits()).reserved_credits === 1);

  console.log('Discount changes');
  await prisma.food.update({ where: { id: food.id }, data: { discount: 10 } });
  await rejects('approval blocked when discount changed', () => approveAdminCampaign({ campaignId: ai.id, adminId: 1 }), /discount changed/);
  assertOk('credit still reserved, not consumed', (await credits()).reserved_credits === 1);
  await prisma.food.update({ where: { id: food.id }, data: { discount: 20 } });
  await approveAdminCampaign({ campaignId: ai.id, adminId: 1 });
  assertOk('credit consumed on approval', (await credits()).reserved_credits === 0);
  const live = await carousel(ai.id);
  assertOk('carousel product_id', live?.product_id === Number(food.id));
  assertOk('carousel language and text', live?.language === 'he' && live?.supporting_text === 'טעים');
  assertOk('sponsored label localised', live?.sponsored_label === 'ממומן');
  assertOk(
    'carousel discount equals checkout discount',
    live?.discount?.discounted_price ===
      50 - productDiscountAmount({ discount: 20, discount_type: 'percent' }, 50) &&
      live?.discount_in_banner === true
  );
  await prisma.food.update({ where: { id: food.id }, data: { discount: 0 } });
  assertOk('stale discount banner hidden', (await carousel(ai.id)) === undefined);
  assertOk('vendor sees stale status', (await getVendorCampaign(restaurantId, ai.id)).discount_status === 'stale');
  await prisma.food.update({ where: { id: food.id }, data: { discount: 20 } });
  assertOk('banner returns when discount is restored', (await carousel(ai.id)) !== undefined);
  await prisma.food.update({ where: { id: food.id }, data: { status: false } });
  assertOk('hidden while product unavailable', (await carousel(ai.id)) === undefined);
  await prisma.food.update({ where: { id: food.id }, data: { status: true } });

  console.log('Manual banner');
  const man = await createVendorDraftCampaign({ ...ref, headline: 'Lunch' });
  const manRef = { ...ref, campaignId: man.id };
  await rejects('small file rejected', async () => setDraftCampaignBannerUpload({ ...manRef, buffer: await solid(300, 150, '#fff'), mentionsDiscount: false }), /at least/);
  await rejects('non-image rejected', () => setDraftCampaignBannerUpload({ ...manRef, buffer: Buffer.from('nope'), mentionsDiscount: false }), /could not be read/);
  const events = () => prisma.promo_studio_banner_generations.count({ where: { campaign_id: BigInt(man.id) } });
  await setDraftCampaignBannerUpload({ ...manRef, buffer: await solid(1200, 600, '#3060a0'), mentionsDiscount: true });
  await rejects('product mandatory for manual banners', () => submitVendorCampaign(manRef), /menu product/);
  const picked = await setDraftCampaignDishFromFood({ ...manRef, foodId: Number(plain.id) });
  assertOk('choosing a product keeps the uploaded banner', Boolean(picked.banner_image));
  assertOk('no dish photo and no AI call', picked.dish_image === null && (await events()) === 0);
  const preview = await getDraftBannerPreview(restaurantId, man.id);
  assertOk('preview explains missing discount', !preview.preview.can_submit && /no active discount/.test(preview.preview.problems.join()));
  const before = await credits();
  await rejects('declared discount without real one rejected', () => submitVendorCampaign(manRef), /no active discount/);
  assertOk('failed submit reserves nothing', (await credits()).reserved_credits === before.reserved_credits);
  await updateDraftCampaignText({ ...manRef, patch: { banner_mentions_discount: false } });
  assertOk('preview ready', (await getDraftBannerPreview(restaurantId, man.id)).preview.can_submit);
  await submitVendorCampaign(manRef);
  await withdrawVendorCampaign(manRef);
  assertOk('withdraw refunds the credit', (await credits()).available_credits === before.available_credits);
  await submitVendorCampaign(manRef);
  await approveAdminCampaign({ campaignId: man.id, adminId: 1 });
  const manLive = await carousel(man.id);
  assertOk('manual banner live without discount', manLive?.product_id === Number(plain.id) && manLive.discount === null);
  await prisma.food.update({ where: { id: plain.id }, data: { discount: 5, discount_type: 'amount' } });
  const badge = await carousel(man.id);
  assertOk('later discount exposed for app badge', badge?.discount?.discounted_price === 45 && badge.discount_in_banner === false);

  console.log('Product removed from the menu / AI menu photo');
  const cheap = await prisma.food.create({
    data: { name: 'Cheese Burger', price: 5, discount: 50, discount_type: 'percent', restaurant_id: restaurantId, image: 'https://cdn.example/vendor/ai/foods/x.jpeg', status: true },
  });
  const old = await prisma.food.create({ data: { name: 'cheese burger', price: 40, restaurant_id: restaurantId, status: true } });
  const moved = await createVendorDraftCampaign({ restaurantId, headline: '50% OFF' });
  await setDraftCampaignDishFromFood({ restaurantId, campaignId: moved.id, foodId: Number(old.id) });
  await prisma.food.delete({ where: { id: old.id } });
  const gone = await getDraftBannerPreview(restaurantId, moved.id);
  assertOk('deleted product is explained', !gone.preview.can_submit && /removed from the menu/.test(gone.preview.problems.join()), gone.preview.problems.join());
  const fixed = await setDraftCampaignDishFromFood({ restaurantId, campaignId: moved.id, foodId: Number(cheap.id) });
  assertOk('50% of 5 is recognised as 2.50', fixed.discount?.value === 50 && fixed.discount.type === 'percent' && fixed.discount.discounted_price === 2.5);
  assertOk('AI menu photo is usable', fixed.dish_image === 'vendor/ai/foods/x.jpeg' && (await getDraftBannerPreview(restaurantId, moved.id)).preview.can_generate);

  console.log('Existing campaigns');
  const legacy = await prisma.promo_studio_campaigns.create({
    data: {
      restaurant_id: BigInt(restaurantId), headline: '50% off', banner_image: 'x/legacy.jpg',
      dish_image: 'x/d.jpg', status: 'active', approved_at: new Date(),
      expires_at: new Date(Date.now() + 86400000), credit_reservation_reference: `${TAG}-legacy`,
    },
  });
  const legacyLive = await carousel(Number(legacy.id));
  assertOk('legacy active campaign still shown', legacyLive !== undefined && legacyLive.product_id === null && legacyLive.discount === null);

  console.log(failures ? `\nFAILED (${failures})` : '\nALL PASS');
}

main()
  .catch((e) => {
    console.error(e);
    failures += 1;
  })
  .finally(async () => {
    const rs = await prisma.restaurants.findMany({ where: { name: { startsWith: TAG } } });
    for (const r of rs) {
      const byId = { restaurant_id: r.id };
      await prisma.promo_studio_banner_generations.deleteMany({ where: byId });
      await prisma.promo_studio_campaigns.deleteMany({ where: byId });
      await prisma.restaurant_ad_credit_transactions.deleteMany({ where: byId });
      await prisma.restaurant_ad_credit_reservations.deleteMany({ where: byId });
      await prisma.restaurant_ad_credit_accounts.deleteMany({ where: byId });
      await prisma.food.deleteMany({ where: { restaurant_id: Number(r.id) } });
      await prisma.restaurant_schedule.deleteMany({ where: { restaurant_id: Number(r.id) } });
      await prisma.restaurants.delete({ where: { id: r.id } });
    }
    await prisma.vendors.deleteMany({ where: { f_name: TAG } });
    await prisma.$disconnect();
    process.exit(failures ? 1 : 0);
  });
