/**
 * Customer wallet Phase 2 fixes — loyalty, admin credits, refunds, expiry, reports, JWT.
 * Run: npm run test:customer-wallet-reliability (setup: docs/FLUTTER_WALLET.md §17)
 */
import { allowedPorts, TEST_JWT_SECRET } from './lib/walletTestEnv';
import assert from 'assert';
import { randomInt } from 'crypto';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import prisma from '../src/config/database';
import { clearBusinessSettingsCache } from '../src/utils/consumer/businessSettings';
import { createWalletTransaction } from '../src/utils/consumer/walletTransactions';
import {
  customerWalletCredit,
  customerWalletDebit,
  expireWalletCreditBucket,
  lockCustomerWalletUser,
  reconcileUserWalletBuckets,
  toMilli,
} from '../src/utils/customerWallet/customerWalletService';
import { expireDueWalletCreditBuckets } from '../src/utils/customerWallet/expiryWorker';
import { walletReportAdmin } from '../src/utils/admin/customers/walletReportAdmin';
import { updateAdminOrderStatus } from '../src/utils/admin/orders/updateStatus';
import { acceptOrderViaPos, rejectOrderViaPos } from '../src/utils/pos/orders/acceptReject';
import { cancelOrder } from '../src/controllers/consumer/Order';
import { updateOrderStatus as driverStatus } from '../src/controllers/deliveryman/Order';
import * as vendorOrders from '../src/controllers/vendor/Order';
import customerRoutes from '../src/routes/admin/customers';
import loyaltyRoutes from '../src/routes/consumer/loyalty';
import { getJwtSecret } from '../src/utils/config/jwtSecret';
import { issueGuestJwt } from '../src/utils/consumer/guestAuth';

const HOUR = 3600_000;
const uniq = () => `${Date.now()}${randomInt(1e4, 1e5)}`;

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/admin', customerRoutes);
  app.use('/loyalty', loyaltyRoutes);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  allowedPorts.add(port);

  const post = async (path: string, body: unknown, token: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const setting = async (key: string, value: string) => {
    await prisma.business_settings.deleteMany({ where: { key } });
    await prisma.business_settings.create({ data: { key, value } });
    clearBusinessSettingsCache();
  };
  const newUser = async (points = 0) => {
    const u = await prisma.users.create({
      data: {
        f_name: 'W', l_name: 'T', phone: `+97250${randomInt(1e8, 1e9)}`,
        status: true, loyalty_point: points,
      },
    });
    const id = Number(u.id);
    return { id, token: jwt.sign({ id, role: 'customer' }, TEST_JWT_SECRET) };
  };
  const newAdmin = async (role: number) => {
    const a = await prisma.admins.create({
      data: { email: `${uniq()}@test.local`, password: 'x', role_id: role },
    });
    return { id: Number(a.id), token: jwt.sign({ id: Number(a.id), role_id: String(role) }, TEST_JWT_SECRET) };
  };
  const user = async (id: number) => {
    const u = await prisma.users.findUniqueOrThrow({ where: { id: BigInt(id) } });
    const { match } = await reconcileUserWalletBuckets(prisma, id);
    assert.ok(match, 'balance must equal the sum of credit buckets');
    return { balance: Number(u.wallet_balance), points: Number(u.loyalty_point) };
  };
  const credit = (userId: number, amount: number, expiresAt: Date | null = null) =>
    prisma.$transaction((tx) =>
      customerWalletCredit(tx, {
        userId, amountMilli: toMilli(amount), transactionType: 'promotional',
        idempotencyKey: `t:${uniq()}`, expiresAt,
      })
    );

  const restaurant = await prisma.restaurants.create({
    data: { name: 'R', phone: uniq().slice(-12), vendor_id: 1, status: true },
  });
  /** An order with `wallet` paid from the wallet; the rest of `amount` paid by card. */
  const newOrder = async (userId: number, amount: number, wallet = amount, over: object = {}) => {
    const now = new Date();
    const order = await prisma.orders.create({
      data: {
        user_id: userId, restaurant_id: Number(restaurant.id), order_amount: amount,
        restaurant_discount_amount: 0, payment_status: 'paid', order_status: 'pending',
        payment_method: wallet === amount ? 'wallet' : 'hypay', order_type: 'take_away',
        created_at: now, updated_at: now, ...over,
      },
    });
    if (wallet > 0) {
      await prisma.$transaction((tx) =>
        createWalletTransaction(tx, {
          userId, amount: wallet, transactionType: 'order_place', reference: Number(order.id),
        })
      );
    }
    return order;
  };
  const call = async (handler: any, req: object) => {
    const out: { status: number; body: any } = { status: 200, body: null };
    const res = {
      status(s: number) { out.status = s; return this; },
      json(b: any) { out.body = b; return this; },
    };
    await handler({ query: {}, params: {}, body: {}, headers: {}, ...req }, res);
    return out;
  };
  const customerCancel = (userId: number, orderId: bigint) =>
    call(cancelOrder, {
      user: { id: String(userId) }, body: { order_id: String(orderId), reason: 'test' },
    });
  const refunds = (userId: number) =>
    prisma.wallet_transactions.count({
      where: { user_id: userId, transaction_type: 'order_refund' },
    });

  await setting('wallet_status', '1');
  await setting('wallet_add_refund', '1');
  await setting('loyalty_point_status', '1');
  await setting('loyalty_point_exchange_rate', '10');
  await setting('loyalty_point_minimum_point', '0');
  await setting('canceled_by_deliveryman', '1');

  let failed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      failed += 1;
      console.log(`  ✗ ${name}\n`, e);
    }
  };

  console.log('Loyalty');
  await test('two equal transfers both credit', async () => {
    const u = await newUser(100);
    assert.strictEqual((await post('/loyalty/transfer', { point: 50 }, u.token)).status, 200);
    assert.strictEqual((await post('/loyalty/transfer', { point: 50 }, u.token)).status, 200);
    assert.deepStrictEqual(await user(u.id), { balance: 10, points: 0 });
  });
  await test('concurrent transfers cannot overspend points', async () => {
    const u = await newUser(100);
    const all = await Promise.all(
      [60, 70, 80, 90].map((point) => post('/loyalty/transfer', { point }, u.token))
    );
    const ok = all.filter((r) => r.status === 200);
    assert.strictEqual(ok.length, 1);
    const s = await user(u.id);
    assert.ok(s.points >= 10 && s.balance === (100 - s.points) / 10, JSON.stringify(s));
  });
  await test('idempotency key replays; reuse with other points is rejected', async () => {
    const u = await newUser(100);
    const body = { point: 40, idempotency_key: 'k1' };
    await Promise.all([1, 2, 3].map(() => post('/loyalty/transfer', body, u.token)));
    assert.deepStrictEqual(await user(u.id), { balance: 4, points: 60 });
    const other = await post('/loyalty/transfer', { ...body, point: 50 }, u.token);
    assert.strictEqual(other.status, 409);
  });
  await test('disabled wallet or too few points changes nothing', async () => {
    const u = await newUser(100);
    await setting('wallet_status', '0');
    const off = await post('/loyalty/transfer', { point: 50 }, u.token);
    await setting('wallet_status', '1');
    assert.strictEqual(off.status, 403);
    assert.strictEqual((await post('/loyalty/transfer', { point: 5 }, u.token)).status, 203);
    assert.strictEqual((await post('/loyalty/transfer', { point: 101 }, u.token)).status, 203);
    assert.deepStrictEqual(await user(u.id), { balance: 0, points: 100 });
  });

  console.log('Admin credits');
  const admin = await newAdmin(1);
  const addFund = (body: object, token = admin.token) => post('/admin/wallet/add-fund', body, token);
  await test('same reference credits two customers, each once, with admin recorded', async () => {
    const [a, b] = [await newUser(), await newUser()];
    const ref = `goodwill-${uniq()}`;
    const first = await addFund({ customer_id: a.id, amount: 20, referance: ref });
    assert.strictEqual(first.body.data.duplicate, false);
    assert.strictEqual(
      (await addFund({ customer_id: b.id, amount: 20, referance: ref })).body.data.duplicate, false
    );
    const retries = await Promise.all(
      [1, 2, 3].map(() => addFund({ customer_id: a.id, amount: 20, referance: ref }))
    );
    assert.ok(retries.every((r) => r.body.data.duplicate && r.body.data.id === first.body.data.id));
    assert.strictEqual((await user(a.id)).balance, 20);
    assert.strictEqual((await user(b.id)).balance, 20);
    assert.strictEqual((await addFund({ customer_id: a.id, amount: 5, referance: ref })).status, 409);
    const report = await walletReportAdmin({ customer_id: a.id });
    assert.strictEqual(report.data[0].created_by_admin_id, admin.id);
    assert.strictEqual(report.data[0].reference, ref);
  });
  await test('double submit without a reference credits once', async () => {
    const u = await newUser();
    await Promise.all([1, 2, 3].map(() => addFund({ customer_id: u.id, amount: 7.5 })));
    assert.strictEqual((await user(u.id)).balance, 7.5);
    await addFund({ customer_id: u.id, amount: 7.5, idempotency_key: uniq() });
    assert.strictEqual((await user(u.id)).balance, 15);
  });
  await test('non-super admins and customers cannot create wallet money', async () => {
    const u = await newUser();
    const staff = await newAdmin(2);
    const body = { customer_id: u.id, amount: 10 };
    assert.strictEqual((await addFund(body, staff.token)).status, 403);
    assert.strictEqual((await post('/admin/wallet/bonuses', {}, staff.token)).status, 403);
    assert.strictEqual((await user(u.id)).balance, 0);
  });

  console.log('Refunds');
  const vendor = await prisma.vendors.create({
    data: { f_name: 'V', phone: uniq().slice(-12), email: `${uniq()}@v.test`, password: 'x', status: true },
  });
  await prisma.restaurants.update({
    where: { id: restaurant.id }, data: { vendor_id: Number(vendor.id) },
  });
  const dm = await prisma.delivery_men.create({
    data: { f_name: 'D', phone: uniq().slice(-12), password: 'x', status: true },
  });
  const paths: Record<string, (o: any, userId: number) => Promise<unknown>> = {
    customer: (o, id) => customerCancel(id, o.id),
    admin: (o) => updateAdminOrderStatus(Number(o.id), 'canceled', 'test'),
    restaurant: (o) =>
      call((vendorOrders as any).updateOrderStatus, {
        user: { id: String(vendor.id), restaurant_id: String(restaurant.id) },
        params: { id: String(o.id) }, body: { status: 'canceled', cancellation_reason: 'test' },
      }),
    driver: (o) =>
      call(driverStatus, {
        user: { id: String(dm.id) }, params: { id: String(o.id) }, body: { status: 'canceled' },
      }),
    POS: (o) => rejectOrderViaPos(o, 'test'),
  };
  for (const [name, cancel] of Object.entries(paths)) {
    await test(`${name} cancellation refunds once`, async () => {
      const u = await newUser();
      await credit(u.id, 50);
      const o = await newOrder(u.id, 30, 30, name === 'driver' ? { delivery_man_id: Number(dm.id) } : {});
      const out = await cancel(o, u.id);
      const row = await prisma.orders.findUniqueOrThrow({ where: { id: o.id } });
      assert.strictEqual(row.order_status, 'canceled', String((out as any)?.body?.msg));
      assert.strictEqual((await user(u.id)).balance, 50);
      await customerCancel(u.id, o.id);
      await updateAdminOrderStatus(Number(o.id), 'canceled');
      assert.strictEqual((await user(u.id)).balance, 50);
      assert.strictEqual(await refunds(u.id), 1);
    });
  }
  await test('simultaneous cancellations refund once', async () => {
    const u = await newUser();
    await credit(u.id, 30);
    const o = await newOrder(u.id, 30);
    await Promise.allSettled([
      customerCancel(u.id, o.id), updateAdminOrderStatus(Number(o.id), 'canceled'),
      rejectOrderViaPos(o), customerCancel(u.id, o.id),
    ]);
    assert.strictEqual((await user(u.id)).balance, 30);
    assert.strictEqual(await refunds(u.id), 1);
  });
  await test('only the wallet part is refunded; card orders are not', async () => {
    const u = await newUser();
    await credit(u.id, 20);
    const mixed = await newOrder(u.id, 50, 20);
    await customerCancel(u.id, mixed.id);
    assert.strictEqual((await user(u.id)).balance, 20);
    const card = await newOrder(u.id, 50, 0);
    const res = await customerCancel(u.id, card.id);
    assert.match(res.body.msg, /contact admin/);
    assert.strictEqual((await user(u.id)).balance, 20);
  });
  await test('refund keeps promo expiry; already expired promo does not come back', async () => {
    const u = await newUser();
    const exp = new Date(Date.now() + HOUR);
    await credit(u.id, 10, exp);
    await credit(u.id, 20);
    const o = await newOrder(u.id, 25);
    await customerCancel(u.id, o.id);
    assert.strictEqual((await user(u.id)).balance, 30);
    const restored = await prisma.wallet_credit_buckets.findMany({
      where: { user_id: u.id, source_reference: String(o.id) }, orderBy: { id: 'asc' },
    });
    assert.deepStrictEqual(
      restored.map((b) => [Number(b.remaining_amount), b.expires_at?.getTime() ?? null]),
      [[10, exp.getTime()], [15, null]]
    );
    await expireDueWalletCreditBuckets(new Date(Date.now() + 2 * HOUR));
    assert.strictEqual((await user(u.id)).balance, 20);
  });
  await test('failed refund rolls back the cancellation', async () => {
    const u = await newUser();
    await credit(u.id, 30);
    const o = await newOrder(u.id, 30);
    await prisma.$executeRawUnsafe(`CREATE FUNCTION wr_fail() RETURNS trigger AS
      $$ BEGIN RAISE EXCEPTION 'simulated crash'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER wr_fail BEFORE INSERT ON wallet_transactions
      FOR EACH ROW EXECUTE FUNCTION wr_fail()`);
    try {
      assert.strictEqual((await customerCancel(u.id, o.id)).status, 500);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER wr_fail ON wallet_transactions');
      await prisma.$executeRawUnsafe('DROP FUNCTION wr_fail()');
    }
    const row = await prisma.orders.findUniqueOrThrow({ where: { id: o.id } });
    assert.strictEqual(row.order_status, 'pending');
    await customerCancel(u.id, o.id);
    assert.strictEqual((await user(u.id)).balance, 30);
  });
  await test('refunded order cannot be reopened; delivered order is not refunded', async () => {
    const u = await newUser();
    await credit(u.id, 60);
    const o = await newOrder(u.id, 30);
    await customerCancel(u.id, o.id);
    await assert.rejects(updateAdminOrderStatus(Number(o.id), 'confirmed'), /cannot be reopened/);
    await assert.rejects(acceptOrderViaPos(o), /updated by someone else/);
    const done = await newOrder(u.id, 30, 30, { order_status: 'delivered', delivered: new Date() });
    await updateAdminOrderStatus(Number(done.id), 'canceled');
    assert.strictEqual((await user(u.id)).balance, 30);
  });
  await test('refund setting off leaves it owed; cancelling again after it is on settles it', async () => {
    const u = await newUser();
    await credit(u.id, 30);
    const o = await newOrder(u.id, 30);
    await setting('wallet_add_refund', '0');
    assert.match((await customerCancel(u.id, o.id)).body.msg, /contact admin/);
    assert.strictEqual((await user(u.id)).balance, 0);
    await setting('wallet_add_refund', '1');
    assert.match((await customerCancel(u.id, o.id)).body.msg, /refunded to wallet/);
    assert.strictEqual((await user(u.id)).balance, 30);
  });

  console.log('Expiry');
  await test('expiry waiting on a checkout only expires what is left', async () => {
    const u = await newUser();
    await credit(u.id, 10, new Date(Date.now() + HOUR));
    const bucket = await prisma.wallet_credit_buckets.findFirstOrThrow({ where: { user_id: u.id } });
    let expiry: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(async (tx) => {
      await lockCustomerWalletUser(tx, u.id);
      expiry = prisma.$transaction((tx2) =>
        expireWalletCreditBucket(tx2, bucket.id, new Date(Date.now() + 2 * HOUR))
      );
      expiry.catch(() => undefined);
      await new Promise((r) => setTimeout(r, 400));
      await customerWalletDebit(tx, {
        userId: u.id, amountMilli: toMilli(6), transactionType: 'order_place',
        idempotencyKey: `t:${uniq()}`,
      });
    });
    await expiry;
    assert.strictEqual((await user(u.id)).balance, 0);
    const row = await prisma.wallet_transactions.findFirstOrThrow({
      where: { user_id: u.id, transaction_type: 'credit_expired' },
    });
    assert.strictEqual(Number(row.debit), 4);
  });

  console.log('Report');
  await test('totals include bonuses and expiry, and match the balance', async () => {
    const u = await newUser();
    await prisma.$transaction((tx) =>
      customerWalletCredit(tx, {
        userId: u.id, amountMilli: toMilli(100.1), adminBonusMilli: toMilli(10.2),
        adminBonusIdempotencyKey: `b:${uniq()}`, transactionType: 'add_fund',
        idempotencyKey: `t:${uniq()}`,
      })
    );
    await credit(u.id, 5, new Date(Date.now() - 1000));
    await expireDueWalletCreditBuckets();
    await newOrder(u.id, 40);
    const { summary } = await walletReportAdmin({ customer_id: u.id });
    assert.deepStrictEqual(summary, {
      total_credit: 115.3, total_bonus: 10.2, total_debit: 45, total_expired: 5, balance: 70.3,
    });
    assert.strictEqual((await user(u.id)).balance, summary.balance);
  });

  console.log('JWT');
  await test('existing tokens work; missing secret and old default are refused', async () => {
    assert.strictEqual((jwt.verify(issueGuestJwt(5n), TEST_JWT_SECRET) as any).id, '5');
    const u = await newUser(10);
    const forged = jwt.sign({ id: admin.id }, 'your_jwt_secret_here');
    assert.strictEqual((await addFund({ customer_id: u.id, amount: 1 }, forged)).status, 401);
    delete process.env.JWT_SECRET;
    try {
      assert.throws(getJwtSecret, /JWT_SECRET is not set/);
      assert.strictEqual((await addFund({ customer_id: u.id, amount: 1 }, forged)).status, 401);
    } finally {
      process.env.JWT_SECRET = TEST_JWT_SECRET;
    }
    assert.strictEqual((await user(u.id)).balance, 0);
  });

  console.log(failed ? `\n${failed} test(s) failed` : '\nAll wallet reliability checks passed.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
