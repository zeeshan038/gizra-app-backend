#!/usr/bin/env node
'use strict';

const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const ALLOWED_ORIGINS = new Set([
  'https://backend-dev.gizra.app',
  'https://dev-backend.gizra.app',
]);
const DEV_ORIGIN = (() => {
  const raw = (process.env.HYP_TEST_BASE_URL ?? '').trim();
  if (!raw) return 'https://backend-dev.gizra.app';
  let url;
  try { url = new URL(raw); } catch { throw new Error(`HYP_TEST_BASE_URL is not a valid URL: ${raw}`); }
  const isLocalhost = (url.protocol === 'http:' || url.protocol === 'https:') &&
    (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (!isLocalhost && !ALLOWED_ORIGINS.has(url.origin)) {
    throw new Error(`HYP_TEST_BASE_URL must be localhost or a known dev origin. Got: ${url.origin}`);
  }
  return url.origin;
})();
const ORDER_API = '/api/consumer/order';
const POLL_INTERVAL_MS = 3_000;
const POLL_LIMIT_MS = 300_000;

function positiveId(name) {
  const value = process.env[name] ?? '';
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error(`Set ${name} to the ID of a dedicated dev test fixture.`);
  }
  return Number(value);
}

async function request(path, token, options = {}, timeout = 15_000) {
  const response = await fetch(`${DEV_ORIGIN}${ORDER_API}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...options.headers },
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || result.status === false) {
    const message = typeof result?.msg === 'string' ? ` ${result.msg}` : '';
    throw new Error(`${path.split('?')[0]} returned HTTP ${response.status}.${message}`);
  }
  return result;
}

function openOutboxReader() {
  const connection = process.env.HYP_TEST_DEV_DB_URL;
  if (!connection) return null;
  const url = new URL(connection);
  if (url.protocol !== 'postgresql:' || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.port !== '5435' || url.pathname !== '/gizra_db' || url.search || url.hash || !url.username) {
    throw new Error('HYP_TEST_DEV_DB_URL must use a dev-only loopback connection on port 5435 to gizra_db.');
  }

  const env = {
    PATH: process.env.PATH,
    PGHOST: url.hostname,
    PGPORT: url.port,
    PGDATABASE: 'gizra_db',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGCONNECT_TIMEOUT: '5',
    PGOPTIONS: '-c default_transaction_read_only=on -c statement_timeout=5000',
  };

  function query(sql, variables = []) {
    const result = spawnSync('psql', ['-X', '-w', '-Atq', '-v', 'ON_ERROR_STOP=1', ...variables], {
      env, input: sql, encoding: 'utf8', timeout: 10_000,
    });
    if (result.error || result.status !== 0) {
      throw new Error('Read-only dev outbox query failed. Check psql, the dev tunnel, and SELECT permissions.');
    }
    return result.stdout.trim();
  }

  query('SELECT count(*) FROM public.order_fulfillment_outbox WHERE false;\n');
  return (orderId, paymentId) => query(
    `SELECT count(*) FROM public.order_fulfillment_outbox
      WHERE order_id = :'order_id' AND payment_request_id = :'payment_id';\n`,
    ['-v', `order_id=${orderId}`, '-v', `payment_id=${paymentId}`],
  );
}

async function main() {
  console.log(`Target: ${DEV_ORIGIN}`);
  const token = process.env.HYP_TEST_CUSTOMER_TOKEN?.trim();
  if (!token) throw new Error('Set HYP_TEST_CUSTOMER_TOKEN to a dev test customer bearer token.');
  if (process.env.HYP_TEST_ISOLATED !== '1') {
    throw new Error('Set HYP_TEST_ISOLATED=1 only after confirming the dev HYP terminal and checkout fixtures are test-only and fulfillment notifications and webhooks can reach only test recipients.');
  }

  const checkout = {
    restaurant_id: positiveId('HYP_TEST_RESTAURANT_ID'),
    items: [{ item_id: positiveId('HYP_TEST_FOOD_ID'), item_type: 'Food', quantity: 1 }],
    order_type: 'take_away',
    is_buy_now: true,
    payment_method: 'hyper_pay',
    payment_platform: 'web',
    callback: `${DEV_ORIGIN}/payment/hyperpay/success`,
  };
  const readOutbox = openOutboxReader();

  const idempotencyKey = randomUUID();
  console.log(`Idempotency key: ${idempotencyKey}`);
  const link = await request('/generate-payment-link', token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(checkout),
  });

  const paymentId = link.payment_request_id;
  const orderId = String(link.order_id ?? '');
  console.log(`Payment request ID: ${paymentId ?? '(missing)'}`);
  console.log(`Order ID: ${orderId || '(missing)'}`);
  if (link.pending_order !== true || !/^[1-9]\d*$/.test(orderId) || typeof paymentId !== 'string' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(paymentId)) {
    throw new Error('Expected a payment request and an existing pending order. Check HYP_PENDING_ORDER_CHECKOUT on dev.');
  }
  const paymentUrl = new URL(link.redirect_link);
  if (paymentUrl.origin !== DEV_ORIGIN || paymentUrl.username || paymentUrl.password ||
      paymentUrl.pathname !== '/payment/hyperpay/pay' || paymentUrl.searchParams.get('payment_id') !== paymentId) {
    throw new Error('The generated payment link is not the expected dev checkout URL.');
  }

  console.log(`Payment URL: ${paymentUrl.href}`);
  console.log('Open the URL in your browser and enter the HYP test card. Polling for up to 5 minutes.');

  let previous;
  const deadline = performance.now() + POLL_LIMIT_MS;
  const statusPath = `/payment-status?payment_request_id=${encodeURIComponent(paymentId)}`;
  while (deadline - performance.now() >= 1) {
    const timeout = Math.min(10_000, Math.floor(deadline - performance.now()));
    const state = await request(statusPath, token, {}, Math.max(1, timeout));
    if (state.status !== true || state.payment_request_id !== paymentId || String(state.order_id) !== orderId) {
      throw new Error('Payment status did not identify the original payment and pending order.');
    }
    const transition = `${state.payment_status} | order=${state.order_status} | payment=${state.order_payment_status} | dispatch=${state.dispatch_status}`;
    if (transition !== previous) console.log(`${new Date().toISOString()} ${transition}`);
    previous = transition;

    if (state.payment_status === 'failed') throw new Error(state.message || 'Payment failed.');
    // The API confirms payment once the order is active. A restaurant may accept it later.
    if (state.payment_status === 'confirmed' && state.order_payment_status === 'paid' &&
        state.order_status && state.order_status !== 'pending_payment') {
      if (readOutbox) {
        const count = readOutbox(orderId, paymentId);
        if (count !== '1') throw new Error(`Expected one matching fulfillment outbox row, found ${count}.`);
        console.log('Outbox: verified one row in the dev database.');
      } else {
        if (state.dispatch_status !== 'pending' && state.dispatch_status !== 'dispatched') {
          throw new Error('Payment was confirmed, but the API reported no fulfillment outbox entry.');
        }
        console.log(`Outbox: reported by the status API (${state.dispatch_status}). Direct DB check skipped.`);
      }
      console.log(`PASS: Payment confirmed and original order ${orderId} is paid and active (${state.order_status}).`);
      return;
    }
    await sleep(Math.max(0, Math.min(POLL_INTERVAL_MS, deadline - performance.now())));
  }
  throw new Error(`Payment did not confirm within 5 minutes. Last status: ${previous ?? 'none'}.`);
}

main().catch((error) => {
  console.error(`FAIL: ${error.message}`);
  process.exitCode = 1;
});
