/**
 * PostgreSQL integration tests for HYP atomic payment commit (Phase 1).
 * Requires DATABASE_URL and migration tables:
 * - payment_requests, orders, order_fulfillment_outbox, order_payments
 * - hyp_payment_financial_exceptions (optional)
 *
 * Mock gateway: skipGatewayVerify on confirm path; direct commit tests call runAtomicVerifiedOrderPayment.
 */
import assert from 'assert';
import { randomUUID } from 'crypto';
import prisma from '../src/config/database';
import { Prisma } from '@prisma/client';
import { runAtomicVerifiedOrderPayment } from '../src/utils/payment/hypAtomicPaymentCommit';
import { confirmAndCompleteHyperPayPayment } from '../src/utils/payment/confirmHyperPayPayment';
import { getHyperPayConfig } from '../src/utils/payment/hyperPayConfig';
import { validateHyperPayCallbackBinding } from '../src/utils/payment/hypPaymentValidation';

const TEST_PREFIX = `hyp-itest-${Date.now()}`;

async function ensureSchema(): Promise<void> {
  await prisma.$queryRaw`SELECT 1 FROM payment_requests LIMIT 1`;
  await prisma.$queryRaw`SELECT 1 FROM order_fulfillment_outbox LIMIT 1`;
}

async function seedPendingOrderPayment(): Promise<{
  userId: bigint;
  orderId: bigint;
  paymentId: string;
  amount: number;
}> {
  const user = await prisma.users.findFirst({ orderBy: { id: 'asc' } });
  if (!user) throw new Error('No users in DB — seed a user first');
  const restaurant = await prisma.restaurants.findFirst({
    where: { status: true },
    orderBy: { id: 'asc' },
  });
  if (!restaurant) throw new Error('No restaurants in DB');

  const amount = 42.5;
  const now = new Date();
  const inserted = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO orders (
      user_id, restaurant_id, order_amount, restaurant_discount_amount,
      payment_status, order_status, order_type, payment_method, checked,
      pending, created_at, updated_at
    ) VALUES (
      ${Number(user.id)},
      ${Number(restaurant.id)},
      ${amount},
      0,
      'unpaid',
      'pending_payment',
      'take_away',
      'digital_payment',
      true,
      ${now},
      ${now},
      ${now}
    )
    RETURNING id
  `;
  const order = { id: inserted[0].id };

  const paymentId = randomUUID();
  await prisma.$executeRaw`
    INSERT INTO payment_requests (
      id, payer_id, receiver_id, payment_amount, success_hook, failure_hook,
      currency_code, payment_method, additional_data, payer_information,
      receiver_information, external_redirect_link, attribute, attribute_id,
      payment_platform, is_paid, created_at, updated_at
    ) VALUES (
      ${paymentId},
      ${String(user.id)},
      ${String(restaurant.id)},
      ${amount},
      'order_place',
      'order_failed',
      'ILS',
      'hyper_pay',
      '{}',
      '{}',
      '{}',
      'gizra://test',
      'order',
      ${order.id.toString()},
      'app',
      false,
      ${now},
      ${now}
    )
  `;

  return { userId: user.id, orderId: order.id, paymentId, amount };
}

async function cleanup(paymentId: string, orderId: bigint): Promise<void> {
  await prisma.$executeRaw`DELETE FROM hyp_payment_financial_exceptions WHERE payment_request_id = ${paymentId}`;
  await prisma.$executeRaw`
    DELETE FROM order_fulfillment_outbox WHERE order_id::text = ${orderId.toString()}
  `;
  await prisma.$executeRaw`DELETE FROM hyp_payment_events WHERE payment_request_id = ${paymentId}`;
  await prisma.$executeRaw`DELETE FROM payment_requests WHERE id = ${paymentId}`;
  await prisma.order_payments.deleteMany({
    where: { order_id: new (await import('@prisma/client')).Prisma.Decimal(orderId.toString()) },
  });
  await prisma.order_details.deleteMany({ where: { order_id: Number(orderId) } });
  await prisma.orders.delete({ where: { id: orderId } }).catch(() => undefined);
}

async function testValidCommitAllRows() {
  const { paymentId, orderId, amount } = await seedPendingOrderPayment();
  try {
    const commit = await runAtomicVerifiedOrderPayment({
      paymentRequestId: paymentId,
      hypTransactionId: `${TEST_PREFIX}-txn-1`,
      gatewaySign: 'sig-test',
    });
    assert.strictEqual(commit.duplicateSuccessfulCharge, false);
    assert.ok(commit.orderId);

    const paid = await prisma.$queryRaw<Array<{ is_paid: boolean }>>`
      SELECT is_paid FROM payment_requests WHERE id = ${paymentId}
    `;
    assert.strictEqual(paid[0].is_paid, true);

    const order = await prisma.orders.findUnique({ where: { id: orderId } });
    assert.strictEqual(order?.payment_status, 'paid');
    assert.strictEqual(order?.order_status, 'pending');

    const op = await prisma.order_payments.findFirst({
      where: { order_id: new Prisma.Decimal(orderId.toString()) },
    });
    assert.ok(op, 'order_payments row must exist');
    assert.strictEqual(op?.payment_status, 'paid');

    const outbox = await prisma.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM order_fulfillment_outbox WHERE order_id::text = ${orderId.toString()}
    `;
    assert.strictEqual(outbox[0].status, 'pending');

    console.log('OK testValidCommitAllRows');
  } finally {
    await cleanup(paymentId, orderId);
  }
}

async function testConcurrentCommitsOneOutbox() {
  const { paymentId, orderId } = await seedPendingOrderPayment();
  try {
    const input = {
      paymentRequestId: paymentId,
      hypTransactionId: `${TEST_PREFIX}-txn-conc`,
      gatewaySign: null as string | null,
    };
    const [a, b] = await Promise.all([
      runAtomicVerifiedOrderPayment(input),
      runAtomicVerifiedOrderPayment(input),
    ]);
    assert.ok(a.orderId && b.orderId);
    const outbox = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
      SELECT COUNT(*)::bigint AS cnt FROM order_fulfillment_outbox
      WHERE order_id::text = ${orderId.toString()}
    `;
    assert.strictEqual(Number(outbox[0].cnt), 1);
    console.log('OK testConcurrentCommitsOneOutbox');
  } finally {
    await cleanup(paymentId, orderId);
  }
}

async function testInvalidOrderReference() {
  const { paymentId, orderId, amount } = await seedPendingOrderPayment();
  try {
    const payment = await prisma.$queryRaw<Array<Record<string, unknown>>>`
      SELECT * FROM payment_requests WHERE id = ${paymentId}
    `;
    const row = payment[0] as { id: string; payment_amount: number; currency_code: string };
    const binding = validateHyperPayCallbackBinding(
      {
        id: row.id,
        payer_id: '1',
        receiver_id: '1',
        payment_amount: Number(row.payment_amount),
        gateway_callback_url: null,
        success_hook: null,
        failure_hook: null,
        transaction_id: null,
        currency_code: 'ILS',
        payment_method: null,
        additional_data: null,
        is_paid: false,
        payer_information: null,
        external_redirect_link: null,
        receiver_information: null,
        attribute_id: orderId.toString(),
        attribute: 'order',
        payment_platform: null,
      },
      {
        Order: randomUUID(),
        Id: 'x',
        CCode: '0',
        Masof: getHyperPayConfig().masof,
        Amount: String(amount),
        Coin: '1',
      }
    );
    assert.strictEqual(binding.ok, false);
    console.log('OK testInvalidOrderReference');
  } finally {
    await cleanup(paymentId, orderId);
  }
}

async function testRollbackOnOutboxConflict() {
  const { paymentId, orderId, amount } = await seedPendingOrderPayment();
  const otherPaymentId = randomUUID();
  const now = new Date();
  await prisma.$executeRaw`
    INSERT INTO payment_requests (
      id, payer_id, receiver_id, payment_amount, success_hook, failure_hook,
      currency_code, payment_method, additional_data, payer_information,
      receiver_information, external_redirect_link, attribute, attribute_id,
      payment_platform, is_paid, created_at, updated_at
    ) VALUES (
      ${otherPaymentId}, '1', '1', ${amount}, 'order_place', 'order_failed', 'ILS', 'hyper_pay',
      '{}', '{}', '{}', 'gizra://test', 'order', ${orderId.toString()}, 'app', true, ${now}, ${now}
    )
  `;
  await prisma.$executeRaw`
    INSERT INTO order_fulfillment_outbox (order_id, payment_request_id, status, created_at, updated_at)
    VALUES (CAST(${orderId.toString()} AS numeric), ${otherPaymentId}, 'pending', ${now}, ${now})
  `;
  await prisma.orders.update({
    where: { id: orderId },
    data: { payment_status: 'paid', order_status: 'pending' },
  });

  try {
    const commit = await runAtomicVerifiedOrderPayment({
      paymentRequestId: paymentId,
      hypTransactionId: `${TEST_PREFIX}-dup2`,
      gatewaySign: null,
    });
    assert.strictEqual(commit.duplicateSuccessfulCharge, true);
    assert.strictEqual(commit.fulfillmentDispatchNeeded, false);
    console.log('OK testRollbackOnOutboxConflict');
  } finally {
    await prisma.$executeRaw`DELETE FROM payment_requests WHERE id = ${otherPaymentId}`;
    await cleanup(paymentId, orderId);
  }
}

async function testConfirmNoNotifyBeforeCommit() {
  let notifyCalled = false;
  const orig = (await import('../src/utils/payment/orderFulfillmentOutbox')).runFulfillmentOutboxOnce;
  const mod = await import('../src/utils/payment/orderFulfillmentOutbox');
  (mod as any).runFulfillmentOutboxOnce = async () => {
    notifyCalled = true;
  };
  const { paymentId, orderId, amount } = await seedPendingOrderPayment();
  try {
    const masof = getHyperPayConfig().masof;
    await confirmAndCompleteHyperPayPayment({
      paymentRequestId: paymentId,
      hypParams: {
        Order: paymentId,
        Id: `${TEST_PREFIX}-confirm`,
        CCode: '0',
        Masof: masof,
        Amount: String(amount),
        Coin: '1',
      },
      source: 'success',
      skipGatewayVerify: true,
    });
    assert.ok(notifyCalled, 'Outbox dispatch should run after commit');
    console.log('OK testConfirmNoNotifyBeforeCommit');
  } finally {
    (mod as any).runFulfillmentOutboxOnce = orig;
    await cleanup(paymentId, orderId);
  }
}

async function main() {
  await ensureSchema();
  await testInvalidOrderReference();
  await testValidCommitAllRows();
  await testConcurrentCommitsOneOutbox();
  await testRollbackOnOutboxConflict();
  await testConfirmNoNotifyBeforeCommit();
  console.log('All HYP payment confirm integration tests passed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });