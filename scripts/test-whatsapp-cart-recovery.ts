/**
 * Abandoned-cart recovery: consent, retry of skipped carts, opt-out, duplicates.
 * Twilio is stubbed. Writes to the database, so it only runs against a throwaway one:
 * WHATSAPP_RECOVERY_TEST_DB=1 npm run test:whatsapp-cart-recovery
 */
import assert from 'assert';

if (process.env.WHATSAPP_RECOVERY_TEST_DB !== '1') {
  console.error('Refusing to run: set WHATSAPP_RECOVERY_TEST_DB=1 and point DATABASE_URL at a throwaway database.');
  process.exit(1);
}
Object.assign(process.env, {
  WHATSAPP_ENABLED: '1',
  WHATSAPP_CART_TWILIO_ENABLED: '1',
  ABANDONED_CART_ENABLED: '1',
  ABANDONED_CART_REMINDERS_ENABLED: '1',
  ABANDONED_CART_DAILY_LIMIT: '1',
  ABANDONED_CART_RETRY_SKIPPED_HOURS: '24',
  WHATSAPP_OTP_ENABLED: '1',
  TWILIO_CONTENT_SID_LOGIN_OTP_HE: 'HXotp',
  TWILIO_CONTENT_SID_ORDER_CONFIRMED_HE: 'HXorder',
  WHATSAPP_CART_RECOVERY_ENABLED: '0',
  TWILIO_ACCOUNT_SID: 'ACfake',
  TWILIO_AUTH_TOKEN: 'fake',
  TWILIO_WHATSAPP_FROM: 'whatsapp:+10000000000',
  TWILIO_CONTENT_SID_ABANDONED_CART_HE: 'HXfake',
});

const sends: string[] = [];
const codes: string[] = [];
let twilioOk = true;
const client = require('../src/utils/whatsapp/client');
client.sendTwilioContentTemplate = async (input: { toWhatsapp: string; contentSid: string; variables: Record<string, string> }) => {
  await new Promise((r) => setTimeout(r, 30));
  if (!twilioOk) return { ok: false, errorMessage: 'boom' };
  if (input.contentSid === 'HXotp') codes.push(input.variables['1']);
  sends.push(input.toWhatsapp);
  return { ok: true, sid: `SM${sends.length}${Math.random()}` };
};

import prisma from '../src/config/database';
import { processAbandonedCarts } from '../src/utils/analytics/worker';
import { enqueueWhatsappMessage, sendQueuedWhatsappMessage } from '../src/utils/whatsapp/messages';
import { sendWhatsappLoginOtp } from '../src/utils/whatsapp/otp';
import { normalizePhoneE164 } from '../src/utils/whatsapp/phone';
import { updateProfile } from '../src/controllers/consumer/Profile';
import {
  sendProfilePhoneOtp,
  verifyProfilePhoneOtp,
} from '../src/controllers/consumer/PhoneVerification';
import { setWhatsappMarketingOptIn } from '../src/utils/whatsapp/consent';

const userIds: number[] = [];
let n = 0;

async function customer(optIn: boolean, phone: string | null = `05${String(Date.now() + ++n).slice(-8)}`) {
  const user = await prisma.users.create({
    data: {
      f_name: 'Test',
      phone,
      phone_verified_number: normalizePhoneE164(phone),
      whatsapp_marketing_opt_in: optIn,
      password: 'x',
      created_at: new Date(),
      updated_at: new Date(),
    },
  });
  const id = Number(user.id);
  userIds.push(id);
  await prisma.carts.create({
    data: { user_id: id, item_id: 1, is_guest: false, item_type: 'Food', price: 10, quantity: 1 },
  });
  return id;
}

async function cart(userId: number, hoursAgo = 1) {
  const at = new Date(Date.now() - hoursAgo * 3600_000);
  const s = await prisma.abandoned_cart_sessions.create({
    data: { user_id: userId, status: 'active', last_activity_at: at, cart_total: 10 },
  });
  return s.id;
}

const get = (id: bigint) => prisma.abandoned_cart_sessions.findUniqueOrThrow({ where: { id } });
const message = (id: bigint) =>
  prisma.whatsapp_messages.findUnique({ where: { idempotency_key: `abandoned_cart:${id}` } });
const optInUser = (id: number, data: Record<string, unknown> = {}) =>
  prisma.users.update({ where: { id: BigInt(id) }, data: { whatsapp_marketing_opt_in: true, ...data } });

async function main() {
  // Not opted in / no phone: skipped, never sent, never auto opted in
  const a = await customer(false);
  const aCart = await cart(a);
  const b = await customer(true, null);
  const bCart = await cart(b);
  await processAbandonedCarts();
  await processAbandonedCarts();
  assert.equal((await get(aCart)).whatsapp_last_error, 'marketing_opt_out');
  assert.equal((await get(bCart)).whatsapp_last_error, 'missing_customer_phone');
  assert.equal(sends.length, 0);
  assert.equal((await prisma.users.findUnique({ where: { id: BigInt(a) } }))?.whatsapp_marketing_opt_in, false);

  // Both become eligible: each skipped cart is sent exactly once
  await optInUser(a);
  await optInUser(b, { phone: '0529998877', phone_verified_number: '+972529998877' });
  await processAbandonedCarts();
  await processAbandonedCarts();
  assert.equal((await get(aCart)).whatsapp_status, 'sent');
  assert.equal((await get(bCart)).whatsapp_status, 'sent');
  assert.equal(sends.length, 2);
  console.log('ok - skipped carts retried once after opt-in / phone added');

  // Overlapping workers cannot double send
  const c = await customer(true);
  const cCart = await cart(c);
  await Promise.all([processAbandonedCarts(), processAbandonedCarts()]);
  await processAbandonedCarts();
  assert.equal(sends.length, 3);
  assert.equal((await get(cCart)).whatsapp_status, 'sent');
  console.log('ok - concurrent ticks send once');

  // Several old skipped carts: one reminder, for the newest only. Outside the window: none
  const d = await customer(false);
  const dOld = await cart(d, 3);
  await processAbandonedCarts();
  const dNew = await cart(d, 2);
  const e = await customer(false);
  const eCart = await cart(e);
  await processAbandonedCarts();
  await prisma.abandoned_cart_sessions.update({
    where: { id: eCart },
    data: { abandoned_at: new Date(Date.now() - 48 * 3600_000) },
  });
  await optInUser(d);
  await optInUser(e);
  await processAbandonedCarts();
  await processAbandonedCarts();
  assert.equal(sends.length, 4);
  assert.equal((await get(dNew)).whatsapp_status, 'sent');
  assert.equal((await get(dOld)).whatsapp_status, 'skipped');
  assert.equal((await get(eCart)).whatsapp_status, 'skipped');
  console.log('ok - one reminder per customer, old carts left alone');

  // Twilio failure then STOP: the queued retry is cancelled, not sent
  twilioOk = false;
  const f = await customer(true);
  const fCart = await cart(f);
  await processAbandonedCarts();
  assert.equal((await get(fCart)).whatsapp_status, 'failed');
  twilioOk = true;
  const phone = (await prisma.users.findUniqueOrThrow({ where: { id: BigInt(f) } })).phone;
  await setWhatsappMarketingOptIn({ phone, optIn: false, source: 'whatsapp_stop' });
  const row = (await message(fCart))!;
  assert.equal((await sendQueuedWhatsappMessage(row.id)).status, 'canceled');
  await processAbandonedCarts();
  assert.equal((await get(fCart)).whatsapp_status, 'skipped');
  assert.equal(sends.length, 4);
  console.log('ok - STOP enforced on retries');

  // Failed send, customer then orders: the retry is cancelled
  twilioOk = false;
  const g = await customer(true);
  const gCart = await cart(g);
  await processAbandonedCarts();
  twilioOk = true;
  await prisma.abandoned_cart_sessions.update({ where: { id: gCart }, data: { status: 'recovered' } });
  assert.equal((await sendQueuedWhatsappMessage((await message(gCart))!.id)).status, 'canceled');
  assert.equal(sends.length, 4);
  console.log('ok - no reminder after the order is placed');

  // Legacy webhook path also needs consent
  process.env.WHATSAPP_CART_TWILIO_ENABLED = '0';
  process.env.WHATSAPP_CART_RECOVERY_ENABLED = '1';
  process.env.WHATSAPP_CART_RECOVERY_WEBHOOK_URL = 'http://127.0.0.1:1/never';
  let posts = 0;
  global.fetch = (async () => {
    posts += 1;
    return { ok: true } as Response;
  }) as typeof fetch;
  const h = await customer(false);
  const hCart = await cart(h);
  await processAbandonedCarts();
  assert.equal((await get(hCart)).whatsapp_last_error, 'marketing_opt_out');
  assert.equal(posts, 0);
  await optInUser(h);
  await processAbandonedCarts();
  assert.equal(posts, 1);
  console.log('ok - webhook path requires opt-in');
  await phoneAndTransactionalChecks();
}

async function call(handler: Function, userId: number, body: object = {}) {
  const out = { status: 0, body: {} as any };
  const res = {
    status(code: number) {
      out.status = code;
      return this;
    },
    json(payload: unknown) {
      out.body = payload;
      return this;
    },
  };
  await handler({ user: { id: userId }, body }, res);
  return out;
}

async function phoneAndTransactionalChecks() {
  process.env.WHATSAPP_CART_TWILIO_ENABLED = '1';
  process.env.WHATSAPP_CART_RECOVERY_ENABLED = '0';

  // Saving a new number leaves it unverified and recovery skips it
  const u = await customer(true);
  const user = () => prisma.users.findUniqueOrThrow({ where: { id: BigInt(u) } });
  const newPhone = `05${String(Date.now() + 77).slice(-8)}`;
  assert.equal((await call(updateProfile, u, { phone: newPhone })).status, 200);
  assert.equal((await user()).is_phone_verified, false);
  assert.equal((await user()).phone_verified_number, null);
  const uCart = await cart(u);
  let before = sends.length;
  await processAbandonedCarts();
  assert.equal((await get(uCart)).whatsapp_last_error, 'phone_not_verified');
  assert.equal(sends.length, before);
  console.log('ok - changed phone is unverified and not messaged');

  // OTP: not in the response, rate limited, attempt limited
  const sent = await call(sendProfilePhoneOtp, u);
  assert.equal(sent.status, 200);
  assert.equal(JSON.stringify(sent.body).includes(codes.at(-1)!), false);
  assert.equal((await call(sendProfilePhoneOtp, u)).body.code, 'otp_cooldown');
  for (let i = 0; i < 5; i++) {
    assert.equal((await call(verifyProfilePhoneOtp, u, { otp: '000000' })).body.code, 'invalid_otp');
  }
  assert.equal((await call(verifyProfilePhoneOtp, u, { otp: codes.at(-1) })).body.code, 'otp_attempts_exceeded');
  await prisma.$executeRaw`DELETE FROM password_resets WHERE email = ${`verify-phone:${u}`}`;
  await call(sendProfilePhoneOtp, u);
  assert.equal((await call(verifyProfilePhoneOtp, u, { otp: codes.at(-1) })).status, 200);
  assert.equal((await user()).is_phone_verified, true);
  // Saving the same number again keeps it verified
  await call(updateProfile, u, { phone: newPhone });
  assert.equal((await user()).phone_verified_number, normalizePhoneE164(newPhone));
  before = sends.length;
  await processAbandonedCarts();
  assert.equal((await get(uCart)).whatsapp_status, 'sent');
  assert.equal(sends.length, before + 1);
  console.log('ok - OTP verification enables recovery');

  // Retries are off unless switched on
  delete process.env.ABANDONED_CART_RETRY_SKIPPED_HOURS;
  const w = await customer(false);
  const wCart = await cart(w);
  await processAbandonedCarts();
  await optInUser(w);
  before = sends.length;
  await processAbandonedCarts();
  assert.equal((await get(wCart)).whatsapp_status, 'skipped');
  assert.equal(sends.length, before);
  console.log('ok - skipped-cart retries disabled by default');

  // Claiming: OTP and transactional messages go out once, without consent or verification
  before = sends.length;
  const otpResult = await sendWhatsappLoginOtp(`05${String(Date.now() + 5).slice(-8)}`, '654321', { userId: w });
  assert.equal(otpResult.sent, true);
  assert.equal(sends.length, before + 1);

  const t = await customer(false);
  const send = () =>
    enqueueWhatsappMessage({
      messageType: 'order_confirmed',
      locale: 'he',
      toPhone: '0541112233',
      variables: { '1': 'x' },
      idempotencyKey: `test-order:${t}`,
      userId: t,
      requireMarketingOptIn: false,
    });
  before = sends.length;
  const results = await Promise.all([send(), send(), send()]);
  assert.equal(sends.length, before + 1);
  assert.ok(results.every((r) => !r.skipped));

  // Worker and enqueue racing for one queued row, then a failed send retried by the worker
  const queued = await enqueueWhatsappMessage({
    messageType: 'order_confirmed',
    locale: 'he',
    toPhone: '0541112233',
    variables: { '1': 'x' },
    idempotencyKey: `test-order-q:${t}`,
    userId: t,
    requireMarketingOptIn: false,
    sendNow: false,
  });
  before = sends.length;
  twilioOk = false;
  assert.equal((await sendQueuedWhatsappMessage(BigInt(queued.id))).status, 'failed');
  twilioOk = true;
  const race = await Promise.all([1, 2, 3].map(() => sendQueuedWhatsappMessage(BigInt(queued.id))));
  assert.equal(sends.length, before + 1);
  assert.ok(race.every((r) => !r.skipped));
  console.log('ok - OTP and transactional sends unaffected by claiming');

  // A second cart the same day is not reminded
  const y = await customer(true);
  await cart(y, 2);
  before = sends.length;
  await processAbandonedCarts();
  const second = await cart(y);
  await processAbandonedCarts();
  assert.equal(sends.length, before + 1);
  assert.equal((await get(second)).whatsapp_last_error, 'daily_limit_reached');
  console.log('ok - daily reminder limit');

  // An order placed without marking the cart recovered still stops the reminder
  const z = await customer(true);
  const zCart = await cart(z);
  await prisma.carts.deleteMany({ where: { user_id: z } });
  before = sends.length;
  await processAbandonedCarts();
  assert.equal((await get(zCart)).status, 'cancelled');
  assert.equal(sends.length, before);
  console.log('ok - emptied cart is not reminded');

  // Off unless switched on
  delete process.env.ABANDONED_CART_REMINDERS_ENABLED;
  const q = await customer(true);
  const qCart = await cart(q);
  await processAbandonedCarts();
  assert.equal((await get(qCart)).whatsapp_last_error, 'reminders_disabled');
  assert.equal(sends.length, before);
  console.log('ok - reminders disabled by default');
}

async function cleanup() {
  await prisma.$executeRaw`DELETE FROM password_resets WHERE created_by = 'verify_phone'`;
  await prisma.whatsapp_messages.deleteMany({ where: { user_id: { in: userIds } } });
  await prisma.abandoned_cart_sessions.deleteMany({ where: { user_id: { in: userIds } } });
  await prisma.carts.deleteMany({ where: { user_id: { in: userIds } } });
  await prisma.users.deleteMany({ where: { id: { in: userIds.map((i) => BigInt(i)) } } });
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    process.exit(process.exitCode ?? 0);
  });
