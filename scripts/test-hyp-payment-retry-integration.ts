/**
 * PostgreSQL integration tests: decline -> retry -> success for HYP card payments.
 * Writes rows and deletes them again. Run against a LOCAL or throwaway database only.
 */
import assert from 'assert';
import { randomUUID } from 'crypto';
import prisma from '../src/config/database';
import { runAtomicVerifiedOrderPayment } from '../src/utils/payment/hypAtomicPaymentCommit';
import { runOrderFailedPaymentHook } from '../src/utils/payment/orderDigitalPaymentHooks';
import {
  isLinkedOrderAlreadyPaid,
  resolvePaymentRequestForRetry,
} from '../src/utils/payment/hypPaymentRetry';
import {
  createPaymentRequest,
  findPaymentRequestById,
  findUnpaidPaymentRequest,
} from '../src/utils/payment/paymentRequestRepository';
import {
  findCheckoutIdempotency,
  saveCheckoutIdempotency,
} from '../src/utils/payment/checkoutIdempotency';

type Seed = { orderId: bigint; paymentId: string; key: string };
const USER_ID = 990001;
const created: bigint[] = [];

async function seed(): Promise<Seed> {
  const rows = await prisma.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO orders (user_id, restaurant_id, order_amount, restaurant_discount_amount,
      payment_status, order_status, order_type, payment_method, checked, created_at, updated_at)
    VALUES (${USER_ID}, 1, 42.5, 0, 'unpaid', 'pending_payment', 'take_away',
      'digital_payment', true, NOW(), NOW())
    RETURNING id
  `;
  const orderId = rows[0].id;
  created.push(orderId);
  const paymentId = await createPaymentRequest({
    payer_id: String(USER_ID),
    receiver_id: '1',
    payment_amount: 42.5,
    success_hook: 'order_place',
    failure_hook: 'order_failed',
    currency_code: 'ILS',
    payment_method: 'hyper_pay',
    additional_data: { checkout_flow: 'payment_first_pending_order', hyp_charge_channel: 'hosted' },
    payer_information: {},
    receiver_information: {},
    external_redirect_link: 'gizra://old',
    attribute: 'order',
    attribute_id: String(orderId),
    payment_platform: 'app',
  });
  const key = randomUUID();
  await saveCheckoutIdempotency({
    idempotencyKey: key,
    userId: USER_ID,
    checkoutPayload: { a: 1 },
    paymentRequestId: paymentId,
    orderId: String(orderId),
  });
  return { orderId, paymentId, key };
}

const decline = async (paymentId: string) =>
  runOrderFailedPaymentHook((await findPaymentRequestById(paymentId))!);
const succeed = (paymentId: string, txn: string) =>
  runAtomicVerifiedOrderPayment({ paymentRequestId: paymentId, hypTransactionId: txn, gatewaySign: null });
const order = (id: bigint) => prisma.orders.findUniqueOrThrow({ where: { id } });
const exceptions = async (orderId: bigint) =>
  (await prisma.$queryRaw<Array<{ exception_type: string }>>`
    SELECT exception_type FROM hyp_payment_financial_exceptions
    WHERE order_id::text = ${String(orderId)}
  `).map((r) => r.exception_type);

const tests: Array<[string, () => Promise<void>]> = [
  ['retry after decline gets a fresh attempt on the same order and succeeds', async () => {
    const s = await seed();
    await decline(s.paymentId);
    assert.equal((await order(s.orderId)).order_status, 'failed');
    const next = await resolvePaymentRequestForRetry(s.paymentId, { callback: 'gizra://new' });
    assert.notEqual(next, s.paymentId);
    assert.equal(await findUnpaidPaymentRequest(s.paymentId), null);
    const fresh = (await findUnpaidPaymentRequest(next))!;
    assert.equal(fresh.external_redirect_link, 'gizra://new');
    assert.ok(!fresh.additional_data!.includes('hyp_charge_channel'));
    assert.equal((await order(s.orderId)).order_status, 'pending_payment');
    assert.equal((await findCheckoutIdempotency(USER_ID, s.key))!.paymentRequestId.trim(), next);
    await succeed(next, 'txn-ok');
    const o = await order(s.orderId);
    assert.deepEqual([o.order_status, o.payment_status, o.failed], ['pending', 'paid', null]);
    assert.equal(await resolvePaymentRequestForRetry(s.paymentId), next);
  }],
  ['concurrent retries create exactly one new attempt', async () => {
    const s = await seed();
    await decline(s.paymentId);
    const ids = await Promise.all([1, 2, 3, 4].map(() => resolvePaymentRequestForRetry(s.paymentId)));
    assert.equal(new Set(ids).size, 1);
    const count = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(*)::int AS n FROM payment_requests WHERE attribute_id = ${String(s.orderId)}
    `;
    assert.equal(count[0].n, 2);
  }],
  ['replay without a decline keeps the same attempt', async () => {
    const s = await seed();
    assert.equal(await resolvePaymentRequestForRetry(s.paymentId), s.paymentId);
  }],
  ['verified success on a request that was declined reactivates the order', async () => {
    const s = await seed();
    await decline(s.paymentId);
    await succeed(s.paymentId, 'txn-same-request');
    const o = await order(s.orderId);
    assert.deepEqual([o.order_status, o.payment_status], ['pending', 'paid']);
  }],
  ['late decline of the old attempt does not fail the order again', async () => {
    const s = await seed();
    await decline(s.paymentId);
    const next = await resolvePaymentRequestForRetry(s.paymentId);
    await decline(s.paymentId);
    assert.equal((await order(s.orderId)).order_status, 'pending_payment');
    await succeed(next, 'txn-new');
    await decline(next);
    assert.equal((await order(s.orderId)).order_status, 'pending');
  }],
  ['both attempts charged: one order, duplicate recorded once', async () => {
    const s = await seed();
    await decline(s.paymentId);
    const next = await resolvePaymentRequestForRetry(s.paymentId);
    await succeed(s.paymentId, 'txn-a');
    assert.equal(await isLinkedOrderAlreadyPaid(next), true);
    assert.equal((await succeed(next, 'txn-b')).duplicateSuccessfulCharge, true);
    await succeed(next, 'txn-b');
    assert.deepEqual(await exceptions(s.orderId), ['duplicate_successful_charge']);
  }],
  ['same request charged twice is recorded as a duplicate', async () => {
    const s = await seed();
    await succeed(s.paymentId, 'txn-1');
    assert.equal((await succeed(s.paymentId, 'txn-2')).duplicateSuccessfulCharge, true);
    assert.equal((await succeed(s.paymentId, 'txn-1')).duplicateSuccessfulCharge, false);
    await succeed(s.paymentId, 'txn-2');
    assert.deepEqual(await exceptions(s.orderId), ['duplicate_successful_charge']);
  }],
  ['charge on a canceled order stays canceled and is flagged', async () => {
    const s = await seed();
    await prisma.orders.update({ where: { id: s.orderId }, data: { order_status: 'canceled' } });
    await succeed(s.paymentId, 'txn-c');
    assert.equal((await order(s.orderId)).order_status, 'canceled');
    assert.deepEqual(await exceptions(s.orderId), ['manual_review_required']);
  }],
];

async function cleanup(): Promise<void> {
  for (const id of created) {
    const ref = String(id);
    await prisma.$executeRaw`DELETE FROM hyp_payment_financial_exceptions WHERE order_id::text = ${ref}`;
    await prisma.$executeRaw`DELETE FROM order_fulfillment_outbox WHERE order_id::text = ${ref}`;
    await prisma.$executeRaw`DELETE FROM checkout_idempotency_keys WHERE order_id = ${ref}`;
    await prisma.$executeRaw`DELETE FROM payment_requests WHERE attribute_id = ${ref}`;
    await prisma.$executeRaw`DELETE FROM order_payments WHERE order_id::text = ${ref}`;
    await prisma.orders.delete({ where: { id } });
  }
}

(async () => {
  let failed = 0;
  try {
    for (const [name, fn] of tests) {
      try {
        await fn();
        console.log('OK  ', name);
      } catch (e) {
        failed += 1;
        console.log('FAIL', name, '-', e instanceof Error ? e.message.split('\n')[0] : e);
      }
    }
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
  process.exit(failed ? 1 : 0);
})();
