#!/usr/bin/env node
'use strict';

/**
 * Local HYP checkout smoke test (real gateway redirect — you complete card in browser).
 *
 * Prereqs:
 *   npm run dev   (or API on HYP_LOCAL_BASE_URL)
 *   npm run seed:demo-checkout
 *   HYP_* and API_PUBLIC_URL in .env
 *
 * Usage:
 *   node scripts/test-hyp-local-e2e.js
 *   node scripts/test-hyp-local-e2e.js --poll   # wait up to 5 min after you pay
 */
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const BASE = (process.env.HYP_LOCAL_BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const API = `${BASE}/api`;
const POLL = process.argv.includes('--poll');
const DEMO_PHONE = '+972501000001';
const DEMO_PASSWORD = 'password';

async function jsonFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers },
  });
  const body = await res.json().catch(() => ({}));
  return { res, body };
}

async function login() {
  const { res, body } = await jsonFetch(`${API}/consumer/login`, {
    method: 'POST',
    body: JSON.stringify({
      login_type: 'manual',
      field_type: 'phone',
      email_or_phone: DEMO_PHONE,
      password: DEMO_PASSWORD,
    }),
  });
  const token = body.data?.token || body.token;
  if (!res.ok || !token) {
    throw new Error(
      `Login failed (${res.status}). Run: npm run seed:demo-checkout or use an existing customer — ${body.msg || 'no token'}`
    );
  }
  return token;
}

async function resolveDemoIds() {
  require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient();
  try {
    let restaurant = await prisma.restaurants.findFirst({
      where: { name: 'Gizra Test Kitchen' },
      orderBy: { id: 'asc' },
    });
    if (!restaurant) {
      restaurant = await prisma.restaurants.findFirst({
        where: { status: true, active: true },
        orderBy: { id: 'asc' },
      });
    }
    const food = restaurant
      ? await prisma.food.findFirst({
          where: { restaurant_id: Number(restaurant.id), status: true },
          orderBy: { id: 'asc' },
        })
      : null;
    if (!restaurant || !food) {
      throw new Error('No active restaurant/food in DB.');
    }
    return { restaurantId: Number(restaurant.id), foodId: Number(food.id) };
  } finally {
    await prisma.$disconnect();
  }
}

async function startCheckout(token, restaurantId, foodId) {
  const idempotencyKey = randomUUID();
  const checkout = {
    restaurant_id: restaurantId,
    order_type: 'take_away',
    is_buy_now: true,
    cart: [{ item_id: foodId, quantity: 1, add_on_ids: [], add_on_qtys: [], variations: [] }],
    payment_method: 'hyper_pay',
    payment_platform: 'web',
    callback: `${BASE}/payment/hyperpay/success`,
  };

  const { res, body } = await jsonFetch(`${API}/consumer/order/generate-payment-link`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(checkout),
  });

  if (!res.ok) {
    throw new Error(`generate-payment-link failed (${res.status}): ${body.msg || JSON.stringify(body)}`);
  }
  return body;
}

async function pollStatus(token, paymentId) {
  const deadline = Date.now() + 300_000;
  let last = '';
  while (Date.now() < deadline) {
    const { res, body } = await jsonFetch(
      `${API}/consumer/order/payment-status?payment_request_id=${encodeURIComponent(paymentId)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw new Error(`payment-status HTTP ${res.status}`);
    const line = `${body.payment_status} | order=${body.order_status} | dispatch=${body.dispatch_status}`;
    if (line !== last) {
      console.log(new Date().toISOString(), line);
      last = line;
    }
    if (body.payment_status === 'confirmed') {
      console.log('PASS: payment confirmed.', body);
      return;
    }
    if (body.payment_status === 'failed') throw new Error(body.message || 'payment failed');
    await sleep(3000);
  }
  throw new Error(`Timed out. Last: ${last}`);
}

async function main() {
  console.log(`API base: ${BASE}`);
  console.log('Logging in as demo consumer…');
  const token = await login();
  const { restaurantId, foodId } = await resolveDemoIds();
  console.log(`Restaurant ${restaurantId}, item ${foodId}`);

  const link = await startCheckout(token, restaurantId, foodId);
  console.log('\n--- Checkout started ---');
  console.log('payment_request_id:', link.payment_request_id);
  console.log('order_id:', link.order_id ?? '(legacy flow — no pending order)');
  console.log('pending_order:', link.pending_order);
  console.log('amount:', link.amount);
  console.log('\nOpen in browser and pay with your HYP test card:\n');
  console.log(link.redirect_link);
  console.log(
    '\nNote: HYP notify/VERIFY need a public URL unless you only test redirect success.'
  );
  console.log('For notify on localhost use ngrok and set API_PUBLIC_URL to the tunnel URL.\n');

  if (POLL && link.payment_request_id) {
    console.log('Polling payment-status (--poll)…');
    await pollStatus(token, link.payment_request_id);
  } else if (link.payment_request_id) {
    console.log(
      `After paying, run:\ncurl -s "${API}/consumer/order/payment-status?payment_request_id=${link.payment_request_id}" -H "Authorization: Bearer <token>"`
    );
    console.log('Or re-run: node scripts/test-hyp-local-e2e.js --poll  (after paying in another terminal)');
  }
}

main().catch((e) => {
  console.error('FAIL:', e.message);
  process.exit(1);
});