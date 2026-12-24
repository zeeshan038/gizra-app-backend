/**
 * Unit tests for HYP native wallet security helpers (no DB / live HYP).
 */
import assert from 'assert';
import { createHash } from 'crypto';
import {
  fingerprintNativeWalletToken,
  NATIVE_WALLET_IN_PROGRESS_STALE_MS,
} from '../src/utils/payment/hypNativeWalletAttempt';
import { readHypChargeChannel } from '../src/utils/payment/hypCheckoutChargeChannel';
import type { PaymentRequestRow } from '../src/utils/payment/paymentRequestRepository';
import {
  HyperPaySoftWalletError,
  hyperPaySoftWalletCharge,
  softResponseToHypParams,
} from '../src/utils/payment/hyperPaySoftWallet';
import {
  validateSoftWalletFinancialResponse,
  resolveSoftWalletTrustLevel,
} from '../src/utils/payment/hyperPaySoftWalletVerification';
import { validateHyperPayCallbackBinding } from '../src/utils/payment/hypPaymentValidation';
import { randomUUID } from 'crypto';
import {
  beginNativeWalletAttempt,
  finishNativeWalletAttempt,
  paymentHasUnresolvedNativeWalletAttempt,
  reserveHostedChargeChannel,
} from '../src/utils/payment/hypNativeWalletAttempt';

function testTokenFingerprintStable() {
  const token = JSON.stringify({ test: 1, nested: { a: true } });
  assert.equal(fingerprintNativeWalletToken(token), fingerprintNativeWalletToken(token));
  assert.notEqual(
    fingerprintNativeWalletToken(token),
    fingerprintNativeWalletToken(JSON.stringify({ test: 2 }))
  );
  console.log('OK wallet token fingerprint');
}

function testChargeChannelRead() {
  const payment = {
    additional_data: JSON.stringify({ hyp_charge_channel: 'native_wallet' }),
  } as PaymentRequestRow;
  assert.equal(readHypChargeChannel(payment), 'native_wallet');
  console.log('OK charge channel read');
}

function testSoftResponseMapping() {
  const params = softResponseToHypParams({ CCode: '0', Id: '123', Order: 'uuid', Amount: '10' });
  assert.equal(params.CCode, '0');
  assert.equal(params.Id, '123');
  console.log('OK soft response mapping');
}

function testSoftWalletTimeoutError() {
  const err = new HyperPaySoftWalletError('timed out', 'timeout');
  assert.equal(err.code, 'timeout');
  console.log('OK soft wallet timeout error class');
}

function testGooglePayTokenForwardedUnchanged() {
  const raw =
    '{"apiVersion":2,"apiVersionMinor":0,"paymentMethodData":{"type":"CARD","description":"Test"}}';
  const params = new URLSearchParams({
    action: 'soft',
    WalletToken: raw,
  });
  assert.equal(params.get('WalletToken'), raw);
  const once = `${'https://pay.hyp.co.il/p/?'}${params.toString()}`;
  assert.ok(once.includes('WalletToken='), 'WalletToken in query');
  assert.ok(!once.includes('WalletToken=%257B'), 'must not double-encode JSON');
  console.log('OK Google Pay WalletToken single URL encoding');
}

function testSoftValidationMissingIdUnresolved() {
  Object.assign(process.env, {
    HYP_MASOF: '0012345678',
    HYP_NATIVE_WALLET_MASOF: '0012345678',
    HYP_FINANCIAL_SUCCESS_CCODES: '0',
    HYP_GOOGLE_PAY_ENVIRONMENT: 'TEST',
  });
  const payment = {
    id: 'pay-1',
    payment_amount: 10,
  } as PaymentRequestRow;
  const noId = { Order: 'pay-1', CCode: '0', Amount: '10', Masof: '0012345678', Coin: '1' };
  const result = validateSoftWalletFinancialResponse(payment, noId);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.disposition, 'unresolved');
  }
  console.log('OK missing Id → unresolved disposition');
}

async function testSoftValidationAndTrust() {
  Object.assign(process.env, {
    HYP_MASOF: '0012345678',
    HYP_NATIVE_WALLET_MASOF: '0012345678',
    HYP_FINANCIAL_SUCCESS_CCODES: '0',
    HYP_GOOGLE_PAY_ENVIRONMENT: 'TEST',
  });
  const payment = {
    id: 'pay-1',
    payment_amount: 10,
    currency_code: 'ILS',
  } as PaymentRequestRow;
  const okParams = {
    Order: 'pay-1',
    Id: '999',
    CCode: '0',
    Amount: '10',
    Masof: '0012345678',
    Coin: '1',
  };
  assert.deepStrictEqual(validateSoftWalletFinancialResponse(payment, okParams), {
    ok: true,
    trust: 'binding_only',
  });
  const amountMismatch = validateSoftWalletFinancialResponse(payment, { ...okParams, Amount: '11' });
  assert.equal(amountMismatch.ok, false);
  if (!amountMismatch.ok) {
    assert.equal(amountMismatch.disposition, 'unresolved');
  }

  const trustNoSign = await resolveSoftWalletTrustLevel(okParams);
  assert.equal(trustNoSign, 'binding_only');

  let verifyCalls = 0;
  const originalFetch = global.fetch;
  global.fetch = async () => {
    verifyCalls++;
    return new Response('CCode=0');
  };
  try {
    const withSign = { ...okParams, Sign: 'sig-abc' };
    assert.equal(await resolveSoftWalletTrustLevel(withSign), 'verify_ok');
    assert.equal(verifyCalls, 1);
  } finally {
    global.fetch = originalFetch;
  }

  assert.deepStrictEqual(validateHyperPayCallbackBinding(payment, okParams), { ok: true });
  console.log('OK soft validation and VERIFY when Sign present');
}

/** Runs one Soft charge against a stubbed fetch; returns the outgoing params, result and log lines. */
async function captureSoftCharge(payerId: string | null, responseBody: string) {
  const envKeys = ['HYP_BASE_URL', 'HYP_MASOF', 'HYP_PASSP', 'HYP_API_KEY', 'HYP_NATIVE_WALLET_MASOF', 'HYP_NATIVE_WALLET_PASSP'];
  const savedEnv = envKeys.map((k) => [k, process.env[k]] as const);
  const originalFetch = global.fetch;
  const originalLog = console.log;
  const urls: string[] = [];
  const logs: string[] = [];
  Object.assign(process.env, {
    HYP_BASE_URL: 'https://hyp.invalid/p/',
    HYP_MASOF: '0012345678',
    HYP_PASSP: 'test-passp',
    HYP_API_KEY: 'test-key',
    HYP_NATIVE_WALLET_MASOF: '0087654321',
    HYP_NATIVE_WALLET_PASSP: 'test-native-passp',
  });
  global.fetch = async (url) => {
    urls.push(String(url));
    return new Response(responseBody);
  };
  console.log = (...args: unknown[]) => void logs.push(args.join(' '));
  try {
    const result = await hyperPaySoftWalletCharge(
      { id: 'pay-1', payer_id: payerId, payment_amount: 20, payer_information: null } as PaymentRequestRow,
      '{"secretToken":"tok-secret"}'
    );
    assert.equal(urls.length, 1, 'exactly one Soft request');
    return { params: new URL(urls[0]).searchParams, result, logs: logs.join('\n') };
  } finally {
    global.fetch = originalFetch;
    console.log = originalLog;
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function testSoftChargeNeverSendsCustomerIdAsIsraeliId() {
  for (const payerId of ['13', '117', '123456789', null]) {
    const { params } = await captureSoftCharge(payerId, 'Id=1&CCode=0&Amount=20');
    assert.deepStrictEqual(params.getAll('UserId'), ['000000000']);
    assert.equal(params.get('action'), 'soft');
    assert.equal(params.get('Masof'), '0087654321');
    assert.equal(params.get('Order'), 'pay-1');
    assert.equal(params.get('Amount'), '20');
    assert.equal(params.get('WalletToken'), '{"secretToken":"tok-secret"}');
  }
  console.log('OK Soft charge sends UserId=000000000, never the customer id');
}

async function testSoftResponseLogSanitized() {
  const body = new URLSearchParams({
    Id: '536162406',
    CCode: '6',
    Amount: '20',
    ACode: 'acode-secret',
    UserId: '987654321',
    L4digit: '4242',
    Tmonth: '11',
    BinCard: '532610',
    firstname: 'FirstSecret',
    cell: '0521234567',
    email: 'secret@example.com',
    errMsg: 'ת.ז. או CVV שגויים. (6)',
  }).toString();
  const { result, logs } = await captureSoftCharge('13', body);
  const line = logs.split('\n').find((l) => l.includes('soft_wallet_response'));
  assert.ok(line, 'response is logged');
  const logged = JSON.parse(line.slice(line.indexOf('{')));
  assert.equal(logged.ccode, '6');
  assert.equal(logged.hyp_id, '536162406');
  assert.equal(logged.err_msg, 'ת.ז. או CVV שגויים. (6)');
  for (const secret of [
    'acode-secret', '987654321', '4242', '532610', 'FirstSecret', '0521234567',
    'secret@example.com', 'secret%40example.com', 'tok-secret', 'test-native-passp',
  ]) {
    assert.ok(!logs.includes(secret), `log must not contain ${secret}`);
  }
  // The caller still receives the full response for validation and reconciliation.
  assert.equal(result.UserId, '987654321');
  assert.equal(result.ACode, 'acode-secret');
  console.log('OK Soft response log keeps CCode/errMsg/Id only');
}

function testStaleMsDefault() {
  assert.ok(NATIVE_WALLET_IN_PROGRESS_STALE_MS >= 30_000);
  console.log('OK in-progress stale default');
}

function testConcurrentFingerprintCollision() {
  const a = fingerprintNativeWalletToken('{"a":1}');
  const b = fingerprintNativeWalletToken('{"a":2}');
  assert.notEqual(a, b);
  assert.equal(a.length, createHash('sha256').digest('hex').length);
  console.log('OK fingerprint distinct tokens');
}

async function canUseDatabase(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;
  try {
    const prisma = (await import('../src/config/database')).default;
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    console.log('SKIP DB integration (database unreachable)');
    return false;
  }
}

async function ensureNativeWalletSchema(): Promise<boolean> {
  const prisma = (await import('../src/config/database')).default;
  try {
    await prisma.$queryRaw`SELECT 1 FROM hyp_native_wallet_attempts LIMIT 1`;
    console.log('OK migration table hyp_native_wallet_attempts');
    return true;
  } catch (e: unknown) {
    const meta =
      e && typeof e === 'object' && 'meta' in e
        ? (e as { meta?: { code?: string } }).meta
        : undefined;
    if (meta?.code === '42P01') {
      console.log(
        'SKIP DB integration (run `npx prisma migrate deploy` for hyp_native_wallet_attempts)'
      );
      return false;
    }
    throw e;
  }
}

async function canRunNativeWalletDbIntegration(): Promise<boolean> {
  if (!(await canUseDatabase())) return false;
  return ensureNativeWalletSchema();
}

async function seedUnpaidPayment(userId: string): Promise<string> {
  const prisma = (await import('../src/config/database')).default;
  const pr = randomUUID();
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO payment_requests (
      id, payer_id, receiver_id, payment_amount, success_hook, failure_hook,
      currency_code, payment_method, additional_data, payer_information,
      receiver_information, external_redirect_link, attribute, attribute_id,
      payment_platform, is_paid, created_at, updated_at
    ) VALUES (
      ${pr}, ${userId}, '1', 9.99, 'order_place', 'order_failed',
      'ILS', 'hyper_pay', '{}', '{}', '{}', 'gizra://test',
      'order_checkout', ${pr}, 'app', false, ${now}, ${now}
    )
  `;
  return pr;
}

async function cleanupPayment(paymentId: string): Promise<void> {
  const prisma = (await import('../src/config/database')).default;
  await prisma.$executeRaw`DELETE FROM hyp_native_wallet_attempts WHERE payment_request_id = ${paymentId}`;
  await prisma.$executeRaw`DELETE FROM payment_requests WHERE id = ${paymentId}`;
}

async function testConcurrentBeginAttemptsIntegration() {
  if (!(await canRunNativeWalletDbIntegration())) return;
  const prisma = (await import('../src/config/database')).default;
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' } });
  if (!user) {
    console.log('SKIP concurrent attempts (no users)');
    return;
  }
  const userId = Number(user.id);
  const paymentId = await seedUnpaidPayment(String(user.id));
  const fp = fingerprintNativeWalletToken('{"integration":"token-a"}');
  try {
    const [a, b] = await Promise.all([
      beginNativeWalletAttempt({
        paymentRequestId: paymentId,
        userId,
        walletType: 'google_pay',
        walletTokenFingerprint: fp,
        idempotencyKey: 'idem-conc-1',
      }),
      beginNativeWalletAttempt({
        paymentRequestId: paymentId,
        userId,
        walletType: 'google_pay',
        walletTokenFingerprint: fp,
        idempotencyKey: 'idem-conc-2',
      }),
    ]);
    const proceed = [a, b].filter((r) => r.action === 'proceed');
    const blocked = [a, b].filter(
      (r) => r.action === 'conflict' || r.action === 'replay' || r.action === 'unresolved'
    );
    assert.equal(proceed.length, 1, 'exactly one Soft attempt slot');
    assert.equal(blocked.length, 1, 'second concurrent request blocked');
    console.log('OK concurrent beginNativeWalletAttempt (one proceed)');
  } finally {
    await cleanupPayment(paymentId);
  }
}

async function testHostedNativeRaceIntegration() {
  if (!(await canRunNativeWalletDbIntegration())) return;
  const prisma = (await import('../src/config/database')).default;
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' } });
  if (!user) return;
  const userId = Number(user.id);
  const paymentId = await seedUnpaidPayment(String(user.id));
  const fp = fingerprintNativeWalletToken('{"race":"native"}');
  try {
    const native = await beginNativeWalletAttempt({
      paymentRequestId: paymentId,
      userId,
      walletType: 'google_pay',
      walletTokenFingerprint: fp,
    });
    assert.equal(native.action, 'proceed');
    const hosted = await reserveHostedChargeChannel(paymentId);
    assert.equal(hosted.ok, false);
    if (!hosted.ok) assert.equal(hosted.httpStatus, 409);
    console.log('OK hosted blocked when native in progress');
  } finally {
    await cleanupPayment(paymentId);
  }
}

async function testUnresolvedBlocksRetryIntegration() {
  if (!(await canRunNativeWalletDbIntegration())) return;
  const prisma = (await import('../src/config/database')).default;
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' } });
  if (!user) return;
  const userId = Number(user.id);
  const paymentId = await seedUnpaidPayment(String(user.id));
  const fp1 = fingerprintNativeWalletToken('{"unresolved":"1"}');
  const fp2 = fingerprintNativeWalletToken('{"unresolved":"2"}');
  try {
    const first = await beginNativeWalletAttempt({
      paymentRequestId: paymentId,
      userId,
      walletType: 'google_pay',
      walletTokenFingerprint: fp1,
    });
    assert.equal(first.action, 'proceed');
    if (first.action !== 'proceed') return;
    await finishNativeWalletAttempt({
      attemptId: first.attemptId,
      status: 'unresolved',
      lastError: 'timeout (test)',
      clearChannel: false,
    });
    assert.equal(await paymentHasUnresolvedNativeWalletAttempt(paymentId), true);
    const retry = await beginNativeWalletAttempt({
      paymentRequestId: paymentId,
      userId,
      walletType: 'google_pay',
      walletTokenFingerprint: fp2,
    });
    assert.equal(retry.action, 'unresolved');
    console.log('OK unresolved blocks new wallet submit');
  } finally {
    await cleanupPayment(paymentId);
  }
}

async function testDuplicateTokenReplayIntegration() {
  if (!(await canRunNativeWalletDbIntegration())) return;
  const prisma = (await import('../src/config/database')).default;
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' } });
  if (!user) return;
  const userId = Number(user.id);
  const paymentId = await seedUnpaidPayment(String(user.id));
  const fp = fingerprintNativeWalletToken('{"replay":"same"}');
  try {
    const first = await beginNativeWalletAttempt({
      paymentRequestId: paymentId,
      userId,
      walletType: 'google_pay',
      walletTokenFingerprint: fp,
      idempotencyKey: 'replay-key',
    });
    assert.equal(first.action, 'proceed');
    if (first.action !== 'proceed') return;
    await finishNativeWalletAttempt({
      attemptId: first.attemptId,
      status: 'succeeded',
      resultOrderId: '1001',
      hypTransactionId: 'hyp-txn-test',
      clearChannel: true,
    });
    const replay = await beginNativeWalletAttempt({
      paymentRequestId: paymentId,
      userId,
      walletType: 'google_pay',
      walletTokenFingerprint: fp,
      idempotencyKey: 'replay-key',
    });
    assert.equal(replay.action, 'replay');
    if (replay.action === 'replay') {
      assert.equal(replay.paymentStatus, 'confirmed');
    }
    console.log('OK idempotency / token replay without second proceed');
  } finally {
    await cleanupPayment(paymentId);
  }
}

async function main() {
  testTokenFingerprintStable();
  testChargeChannelRead();
  testSoftResponseMapping();
  testSoftWalletTimeoutError();
  testGooglePayTokenForwardedUnchanged();
  testSoftValidationMissingIdUnresolved();
  await testSoftValidationAndTrust();
  await testSoftChargeNeverSendsCustomerIdAsIsraeliId();
  await testSoftResponseLogSanitized();
  testStaleMsDefault();
  testConcurrentFingerprintCollision();
  await testConcurrentBeginAttemptsIntegration();
  await testHostedNativeRaceIntegration();
  await testUnresolvedBlocksRetryIntegration();
  await testDuplicateTokenReplayIntegration();
  console.log('All HYP native wallet unit checks passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});