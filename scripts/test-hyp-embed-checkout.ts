/**
 * Unit + optional DB integration tests for HYP embedded checkout (Phase 1).
 */
import assert from 'assert';
import { randomUUID } from 'crypto';
import {
  mintHypEmbedCheckoutSession,
  verifyHypEmbedCheckoutSession,
} from '../src/utils/payment/hypCheckoutEmbedSession';
import {
  isHypEmbedCheckoutEnabled,
  hypEmbedSessionTtlMs,
} from '../src/utils/payment/hypEmbedCheckoutConfig';
import {
  buildPaymentLinkApiResponse,
  resolveCheckoutMode,
} from '../src/utils/payment/buildPaymentLinkResponse';
import {
  hyperPayEmbedContentSecurityPolicy,
  renderHyperPayEmbedHtml,
} from '../src/utils/payment/hyperPayEmbedPage';
import { validatePaymentForEmbedAccess } from '../src/utils/payment/hyperPayCheckoutResolve';

function testFeatureFlagDefaultOff() {
  const prev = process.env.HYP_EMBED_CHECKOUT;
  delete process.env.HYP_EMBED_CHECKOUT;
  assert.equal(isHypEmbedCheckoutEnabled(), false);
  process.env.HYP_EMBED_CHECKOUT = '1';
  assert.equal(isHypEmbedCheckoutEnabled(), true);
  if (prev !== undefined) process.env.HYP_EMBED_CHECKOUT = prev;
  else delete process.env.HYP_EMBED_CHECKOUT;
  console.log('OK feature flag');
}

function testCheckoutMode() {
  assert.equal(resolveCheckoutMode(undefined, 'app'), 'redirect');
  assert.equal(resolveCheckoutMode('redirect', 'app'), 'redirect');
  assert.equal(resolveCheckoutMode('embed', 'app'), 'embed');
  assert.throws(() => resolveCheckoutMode('invalid', 'app'));
  console.log('OK checkout_mode');
}

function testSessionRoundTrip() {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-embed-secret';
  const pr = randomUUID();
  const token = mintHypEmbedCheckoutSession({
    paymentRequestId: pr,
    userId: 42,
    orderId: '1001',
    ttlMs: 60_000,
  });
  const v = verifyHypEmbedCheckoutSession(token);
  assert.equal(v.ok, true);
  if (!v.ok) return;
  assert.equal(v.claims.pr, pr);
  assert.equal(v.claims.uid, 42);
  assert.equal(v.claims.oid, '1001');
  console.log('OK session round-trip');
}

function testExpiredSession() {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-embed-secret';
  const token = mintHypEmbedCheckoutSession({
    paymentRequestId: randomUUID(),
    userId: 1,
    ttlMs: -1000,
  });
  const v = verifyHypEmbedCheckoutSession(token);
  assert.equal(v.ok, false);
  if (v.ok) return;
  assert.equal(v.httpStatus, 410);
  console.log('OK expired session');
}

function testTamperedSession() {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-embed-secret';
  const token = mintHypEmbedCheckoutSession({
    paymentRequestId: randomUUID(),
    userId: 1,
  });
  const bad = `${token}x`;
  const v = verifyHypEmbedCheckoutSession(bad);
  assert.equal(v.ok, false);
  console.log('OK tampered session');
}

function testLegacyApiResponse() {
  process.env.HYP_EMBED_CHECKOUT = '0';
  process.env.API_PUBLIC_URL = 'http://localhost:3000';
  const body = buildPaymentLinkApiResponse({
    paymentMethod: 'hyper_pay',
    paymentRequestId: randomUUID(),
    userId: 99,
    checkoutMode: 'redirect',
    orderId: '5',
    amount: 10,
    pendingOrder: true,
  });
  assert.ok(body.redirect_link.includes('/payment/hyperpay/pay?payment_id='));
  assert.equal(body.checkout_mode, 'redirect');
  assert.equal(body.embedded_checkout_url, undefined);
  assert.equal(body.payment_request_id.length, 36);
  console.log('OK legacy redirect response');
}

function testEmbedOmittedWhenFlagOff() {
  process.env.HYP_EMBED_CHECKOUT = '0';
  process.env.API_PUBLIC_URL = 'http://localhost:3000';
  process.env.JWT_SECRET = 'test-embed-secret';
  const body = buildPaymentLinkApiResponse({
    paymentMethod: 'hyper_pay',
    paymentRequestId: randomUUID(),
    userId: 7,
    checkoutMode: 'embed',
  });
  assert.equal(body.checkout_mode, 'embed');
  assert.equal(body.embedded_checkout_url, undefined);
  console.log('OK embed URL omitted when flag off');
}

function testEmbedResponseWhenEnabled() {
  process.env.HYP_EMBED_CHECKOUT = '1';
  process.env.API_PUBLIC_URL = 'http://localhost:3000';
  process.env.JWT_SECRET = 'test-embed-secret';
  const pr = randomUUID();
  const body = buildPaymentLinkApiResponse({
    paymentMethod: 'hyper_pay',
    paymentRequestId: pr,
    userId: 7,
    checkoutMode: 'embed',
    pendingOrder: true,
  });
  assert.equal(body.checkout_mode, 'embed');
  assert.ok(body.embedded_checkout_url?.includes('/payment/hyperpay/embed?session='));
  assert.ok(body.redirect_link.includes(pr));
  console.log('OK embed API response');
}

function testEmbedHtml() {
  const html = renderHyperPayEmbedHtml({
    iframeSrc: 'https://pay.hyp.co.il/p/?action=pay&signature=abc',
    paymentRequestId: randomUUID(),
    amount: 12.5,
    currencyCode: 'ILS',
  });
  assert.ok(html.includes('allow="payment"'));
  assert.ok(html.includes('allowpaymentrequest'));
  assert.ok(html.includes('dir="rtl"'));
  assert.ok(html.includes('hyp-payment-iframe'));
  assert.ok(!html.includes('PassP'));
  const csp = hyperPayEmbedContentSecurityPolicy();
  assert.ok(csp.includes('pay.hyp.co.il'));
  console.log('OK embed HTML + CSP');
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

async function testEmbedAccessIntegration() {
  if (!(await canUseDatabase())) return;
  const prisma = (await import('../src/config/database')).default;
  const users = await prisma.users.findMany({ take: 2, orderBy: { id: 'asc' } });
  if (users.length < 1) {
    console.log('SKIP embed access integration (no users)');
    return;
  }
  const ownerId = Number(users[0].id);
  const otherId = users[1] ? Number(users[1].id) : ownerId + 999_999;
  const unpaidId = randomUUID();
  const paidId = randomUUID();
  const now = new Date();
  for (const row of [
    { id: unpaidId, paid: false },
    { id: paidId, paid: true },
  ]) {
    await prisma.$executeRaw`
      INSERT INTO payment_requests (
        id, payer_id, receiver_id, payment_amount, success_hook, failure_hook,
        currency_code, payment_method, additional_data, payer_information,
        receiver_information, external_redirect_link, attribute, attribute_id,
        payment_platform, is_paid, created_at, updated_at
      ) VALUES (
        ${row.id}, ${String(ownerId)}, '1', 2.5, 'order_place', 'order_failed',
        'ILS', 'hyper_pay', '{}', '{}', '{}', 'gizra://test',
        'order_checkout', ${row.id}, 'app', ${row.paid}, ${now}, ${now}
      )
    `;
  }

  let r = await validatePaymentForEmbedAccess({
    paymentRequestId: unpaidId,
    userId: otherId,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'forbidden');

  r = await validatePaymentForEmbedAccess({ paymentRequestId: unpaidId, userId: ownerId });
  assert.equal(r.ok, true);

  r = await validatePaymentForEmbedAccess({ paymentRequestId: paidId, userId: ownerId });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'paid');

  await prisma.$executeRaw`DELETE FROM payment_requests WHERE id = ${unpaidId} OR id = ${paidId}`;
  console.log('OK embed access integration');
}

async function testRefreshDoesNotCreateNewPaymentIntegration() {
  if (!(await canUseDatabase())) return;
  const prisma = (await import('../src/config/database')).default;
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-embed-secret';
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' } });
  if (!user) {
    console.log('SKIP refresh integration (no users)');
    return;
  }
  const pr = randomUUID();
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO payment_requests (
      id, payer_id, receiver_id, payment_amount, success_hook, failure_hook,
      currency_code, payment_method, additional_data, payer_information,
      receiver_information, external_redirect_link, attribute, attribute_id,
      payment_platform, is_paid, created_at, updated_at
    ) VALUES (
      ${pr}, ${String(user.id)}, '1', 1, 'order_place', 'order_failed',
      'ILS', 'hyper_pay', '{}', '{}', '{}', 'gizra://test',
      'order_checkout', ${pr}, 'app', false, ${now}, ${now}
    )
  `;
  const t1 = mintHypEmbedCheckoutSession({
    paymentRequestId: pr,
    userId: Number(user.id),
  });
  const t2 = mintHypEmbedCheckoutSession({
    paymentRequestId: pr,
    userId: Number(user.id),
  });
  assert.notStrictEqual(t1, t2);
  const count = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT COUNT(*)::bigint AS n FROM payment_requests WHERE id = ${pr}
  `;
  assert.equal(String(count[0]?.n), '1');
  await prisma.$executeRaw`DELETE FROM payment_requests WHERE id = ${pr}`;
  console.log('OK refresh re-mint same payment_request');
}

async function main() {
  testFeatureFlagDefaultOff();
  testCheckoutMode();
  testSessionRoundTrip();
  testExpiredSession();
  testTamperedSession();
  testLegacyApiResponse();
  testEmbedOmittedWhenFlagOff();
  testEmbedResponseWhenEnabled();
  testEmbedHtml();
  await testEmbedAccessIntegration();
  await testRefreshDoesNotCreateNewPaymentIntegration();
  void hypEmbedSessionTtlMs;
  console.log('All HYP embed checkout tests passed.');
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});