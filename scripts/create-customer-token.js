#!/usr/bin/env node
'use strict';

/**
 * Creates a customer account on the dev backend (or reuses an existing one)
 * and prints the bearer token for use with other test scripts.
 *
 * Usage:
 *   node scripts/create-customer-token.js
 *
 * Optional env vars:
 *   BASE_URL   – default: https://backend-dev.gizra.app
 *   CUST_PHONE – default: +9660000000001  (change to avoid collisions)
 *   CUST_EMAIL – default: (none)
 *   CUST_PASS  – default: TestPass123!
 *   CUST_FNAME – default: Test
 *   CUST_LNAME – default: Customer
 */

const BASE_URL  = (process.env.BASE_URL  || 'https://backend-dev.gizra.app').replace(/\/$/, '');
const PHONE     = process.env.CUST_PHONE || '+9660000000001';
const EMAIL     = process.env.CUST_EMAIL || '';
const PASSWORD  = process.env.CUST_PASS  || 'TestPass123!';
const F_NAME    = process.env.CUST_FNAME || 'Test';
const L_NAME    = process.env.CUST_LNAME || 'Customer';

async function post(path, body) {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await response.json().catch(() => null);
  return { status: response.status, ok: response.ok, json };
}

async function main() {
  // ── 1. Register (ignore "already registered" errors) ──────────────────────
  console.log(`Registering customer  phone=${PHONE}  base=${BASE_URL}`);
  const registerBody = {
    f_name: F_NAME,
    l_name: L_NAME,
    phone: PHONE,
    password: PASSWORD,
    ...(EMAIL ? { email: EMAIL } : {}),
  };

  const reg = await post('/api/consumer/register', registerBody);

  if (reg.ok && reg.json?.status === true) {
    console.log(`Registered:  id=${reg.json.data?.id}  phone=${reg.json.data?.phone}`);
  } else if (
    reg.status === 403 &&
    typeof reg.json?.msg === 'string' &&
    reg.json.msg.includes('already registered')
  ) {
    console.log('Account already exists – proceeding to login.');
  } else {
    throw new Error(
      `Registration failed (HTTP ${reg.status}): ${reg.json?.msg ?? JSON.stringify(reg.json)}`
    );
  }

  // ── 2. Login ───────────────────────────────────────────────────────────────
  console.log('Logging in…');
  const loginBody = {
    login_type: 'manual',
    field_type: 'phone',
    email_or_phone: PHONE,
    password: PASSWORD,
  };

  const login = await post('/api/consumer/login', loginBody);

  if (!login.ok || login.json?.status !== true || !login.json?.data?.token) {
    throw new Error(
      `Login failed (HTTP ${login.status}): ${login.json?.msg ?? JSON.stringify(login.json)}`
    );
  }

  const token = login.json.data.token;

  // ── 3. Output ──────────────────────────────────────────────────────────────
  console.log('\n── Bearer token ──────────────────────────────────────────────');
  console.log(token);
  console.log('──────────────────────────────────────────────────────────────');
  console.log('\nTo use with the payment test script:');
  console.log(`  HYP_TEST_CUSTOMER_TOKEN="${token}" \\\n  HYP_TEST_ISOLATED=1 \\\n  HYP_TEST_RESTAURANT_ID=<id> \\\n  HYP_TEST_FOOD_ID=<id> \\\n  node scripts/test-hyp-payment.js`);
}

main().catch((err) => {
  console.error(`FAIL: ${err.message}`);
  process.exitCode = 1;
});
