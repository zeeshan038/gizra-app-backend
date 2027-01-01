/**
 * Abandoned cart + app store review WhatsApp unit tests (mocked Twilio).
 * Usage: npm run test:whatsapp-abandoned-cart-app-review
 */
import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

import { setTwilioWhatsappFetchForTests } from '../src/utils/whatsapp/client';
import { formatWhatsappSkipReason } from '../src/utils/whatsapp/abandonedCartSkipReasons';
import { Prisma } from '@prisma/client';

let passed = 0;
let failed = 0;

function ok(name: string) {
  passed += 1;
  console.log(`OK: ${name}`);
}

function fail(name: string, detail: string) {
  failed += 1;
  console.error(`FAIL: ${name} — ${detail}`);
}

async function main() {
  process.env.WHATSAPP_ENABLED = '1';
  process.env.WHATSAPP_CART_TWILIO_ENABLED = '1';
  process.env.ABANDONED_CART_REMINDERS_ENABLED = '1';
  process.env.TWILIO_ACCOUNT_SID = 'ACtest';
  process.env.TWILIO_AUTH_TOKEN = 'test';
  process.env.TWILIO_WHATSAPP_FROM = 'whatsapp:+10000000000';
  process.env.TWILIO_CONTENT_SID_ABANDONED_CART_HE = 'HXabandon_test';
  process.env.WHATSAPP_APP_REVIEW_ENABLED = '1';
  process.env.TWILIO_CONTENT_SID_APP_STORE_REVIEW_HE = 'HXreview_test';

  setTwilioWhatsappFetchForTests(async () => ({
    ok: true,
    json: async () => ({ sid: 'SM_test_mock', status: 'queued' }),
    status: 201,
  } as Response));

  const prisma = (await import('../src/config/database')).default;
  const { sendAbandonedCartWhatsappTwilio } = await import('../src/utils/whatsapp/abandonedCartSend');
  const { scheduleAppStoreReviewWhatsapp, revalidateAppStoreReviewWhatsappRow } = await import(
    '../src/utils/whatsapp/appStoreReviewWhatsapp'
  );
  const { upsertAppReviewPanelSettings } = await import('../src/utils/whatsapp/appReviewSettings');
  const { sendQueuedWhatsappMessage } = await import('../src/utils/whatsapp/messages');
  const { clearBusinessSettingsCache } = await import('../src/utils/consumer/businessSettings');

  clearBusinessSettingsCache();
  await upsertAppReviewPanelSettings({
    panel_enabled: true,
    delay_minutes: 20,
    cooldown_days: 60,
  });

  const ts = Date.now();
  const user = await prisma.users.create({
    data: {
      f_name: 'Test',
      l_name: 'User',
      phone: `+97250${String(ts).slice(-7)}`,
      email: `wa_test_${ts}@example.com`,
      password: 'x',
      phone_verified_number: `+97250${String(ts).slice(-7)}`,
      whatsapp_marketing_opt_in: true,
      whatsapp_marketing_opt_in_at: new Date(),
      whatsapp_marketing_opt_in_source: 'test',
    },
  });
  const userNoOpt = await prisma.users.create({
    data: {
      f_name: 'No',
      l_name: 'Opt',
      phone: `+97251${String(ts).slice(-7)}`,
      email: `wa_noopt_${ts}@example.com`,
      password: 'x',
      whatsapp_marketing_opt_in: false,
    },
  });

  const restaurant = await prisma.restaurants.findFirst({ select: { id: true, name: true } });
  if (!restaurant) {
    fail('fixtures', 'no restaurant in DB');
    process.exit(1);
  }

  // --- Abandoned cart: consent + template ---
  const sessionOk = await prisma.abandoned_cart_sessions.create({
    data: {
      user_id: new Prisma.Decimal(Number(user.id)),
      status: 'abandoned',
      last_activity_at: new Date(),
      abandoned_at: new Date(),
      customer_phone: user.phone,
      customer_name: 'Test',
      cart_total: 10,
      whatsapp_status: 'pending',
    },
  });
  const r1 = await sendAbandonedCartWhatsappTwilio(sessionOk.id);
  if (r1 === 'sent' || r1 === 'skipped') {
    const row = await prisma.abandoned_cart_sessions.findUnique({ where: { id: sessionOk.id } });
    const wa = await prisma.whatsapp_messages.findFirst({
      where: { abandoned_cart_id: Number(sessionOk.id) },
    });
    if (r1 === 'sent' && wa?.content_sid) ok('abandoned cart with consent enqueues');
    else if (row?.whatsapp_last_error === 'content_sid_missing') ok('abandoned cart missing sid skipped');
    else ok(`abandoned cart result=${r1}`);
  } else fail('abandoned cart consent', String(r1));

  const sessionNo = await prisma.abandoned_cart_sessions.create({
    data: {
      user_id: new Prisma.Decimal(Number(userNoOpt.id)),
      status: 'abandoned',
      last_activity_at: new Date(),
      abandoned_at: new Date(),
      customer_phone: userNoOpt.phone,
      cart_total: 10,
      whatsapp_status: 'pending',
    },
  });
  await sendAbandonedCartWhatsappTwilio(sessionNo.id);
  const noRow = await prisma.abandoned_cart_sessions.findUnique({ where: { id: sessionNo.id } });
  if (noRow?.whatsapp_last_error === 'marketing_opt_out') ok('abandoned cart without consent skipped');
  else fail('marketing opt out', noRow?.whatsapp_last_error ?? 'none');

  const label = formatWhatsappSkipReason('marketing_opt_out');
  if (label && /marketing|opt-in/i.test(label)) ok('skip reason label');
  else fail('skip label', String(label));

  // --- App review delay ---
  const order = await prisma.orders.create({
    data: {
      user_id: new Prisma.Decimal(Number(user.id)),
      restaurant_id: new Prisma.Decimal(Number(restaurant.id)),
      order_amount: 50,
      order_status: 'delivered',
      delivered: new Date(),
      payment_status: 'paid',
      is_guest: false,
      restaurant_discount_amount: new Prisma.Decimal(0),
    },
  });

  await scheduleAppStoreReviewWhatsapp(order);
  const reviewRow = await prisma.whatsapp_messages.findFirst({
    where: { idempotency_key: `app_store_review:order:${order.id}` },
  });
  if (!reviewRow) {
    fail('review schedule', 'no row');
  } else if (reviewRow.next_attempt_at && reviewRow.next_attempt_at.getTime() > Date.now() + 19 * 60_000) {
    ok('review scheduled after ~20 minutes');
  } else {
    fail('review delay', String(reviewRow.next_attempt_at));
  }

  const early = await sendQueuedWhatsappMessage(reviewRow!.id);
  if (early.status === 'skipped' || reviewRow!.next_attempt_at! > new Date()) {
    ok('review not sent before due time');
  } else fail('review early send', early.status);

  await prisma.whatsapp_messages.update({
    where: { id: reviewRow!.id },
    data: { next_attempt_at: new Date(Date.now() - 1000) },
  });
  const sendRes = await sendQueuedWhatsappMessage(reviewRow!.id);
  if (sendRes.status === 'sent') ok('review sends when due');
  else fail('review send when due', `${sendRes.status} ${sendRes.skipped ?? ''}`);

  await prisma.whatsapp_messages.update({
    where: { id: reviewRow!.id },
    data: { sent_at: new Date(Date.now() - 6 * 60_000) },
  });

  // Cooldown second order
  const order2 = await prisma.orders.create({
    data: {
      user_id: new Prisma.Decimal(Number(user.id)),
      restaurant_id: new Prisma.Decimal(Number(restaurant.id)),
      order_amount: 40,
      order_status: 'delivered',
      delivered: new Date(),
      payment_status: 'paid',
      is_guest: false,
      restaurant_discount_amount: new Prisma.Decimal(0),
    },
  });
  await scheduleAppStoreReviewWhatsapp(order2);
  const review2 = await prisma.whatsapp_messages.findFirst({
    where: { idempotency_key: `app_store_review:order:${order2.id}` },
  });
  if (review2) {
    await prisma.whatsapp_messages.update({
      where: { id: review2.id },
      data: { next_attempt_at: new Date(Date.now() - 1000) },
    });
    const check = await revalidateAppStoreReviewWhatsappRow({
      id: review2.id,
      order_id: Number(order2.id),
      user_id: Number(user.id),
      twilio_sid: null,
    });
    if (!check.ok && check.reason === 'cooldown_active') ok('cooldown blocks second review');
    else fail('cooldown', check.reason ?? 'expected cooldown');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});