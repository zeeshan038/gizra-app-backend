/**
 * Customer wallet Phase 1 fixes — HYP top-up, recovery and wallet checkout.
 *
 * Drives the real HTTP routes against a throwaway PostgreSQL database and a local fake HYP
 * server. Refuses any database that is not local and named *test*.
 * Setup: docs/FLUTTER_WALLET.md §17. Run: npm run test:customer-wallet-top-up
 */
import { allowedPorts, TEST_JWT_SECRET } from './lib/walletTestEnv';
import assert from 'assert';
import { randomInt } from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';

const MASOF = '0010000000';
let verifyMode: 'ok' | 'reject' | 'down' = 'ok';
const hyp = http.createServer((req, res) => {
  const q = new URL(req.url ?? '/', 'http://hyp').searchParams;
  if (q.get('What') === 'SIGN') return void res.end('signature=fake&Order=' + q.get('Order'));
  if (verifyMode === 'down') return void req.socket.destroy();
  const ok = verifyMode === 'ok' && q.get('Sign') === `sign-${q.get('Order')}-${q.get('Id')}`;
  res.end(`CCode=${ok ? '0' : '902'}`);
});

const listen = (s: http.Server) =>
  new Promise<number>((r) => s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      allowedPorts.add(port);
      r(port);
    })
  );

async function main() {
  const hypPort = await listen(hyp);
  Object.assign(process.env, {
    HYP_BASE_URL: `http://127.0.0.1:${hypPort}/`,
    HYP_MASOF: MASOF,
    HYP_PASSP: 'test',
    HYP_API_KEY: 'test',
    HYP_FINANCIAL_SUCCESS_CCODES: '0',
    API_PUBLIC_URL: 'http://127.0.0.1',
  });

  const express = (await import('express')).default;
  const jwt = (await import('jsonwebtoken')).default;
  const prisma = (await import('../src/config/database')).default;
  const { clearBusinessSettingsCache } = await import('../src/utils/consumer/businessSettings');
  const { reconcileWalletTopUps } = await import('../src/utils/payment/walletTopUpReconciliation');
  const { createWalletTransaction } = await import('../src/utils/consumer/walletTransactions');
  const pay = await import('../src/controllers/payment/HyperPayController');

  const app = express();
  app.use(express.json());
  app.use('/wallet', (await import('../src/routes/consumer/wallet')).default);
  app.use('/order', (await import('../src/routes/consumer/order')).default);
  app.all('/pay', pay.hyperPayCheckout);
  app.all('/success', pay.hyperPaySuccess);
  app.all('/failed', pay.hyperPayFailed);
  app.all('/notify', pay.hyperPayWebhook);
  const server = http.createServer(app);
  const base = `http://127.0.0.1:${await listen(server)}`;

  async function setting(key: string, value: string) {
    await prisma.business_settings.deleteMany({ where: { key } });
    await prisma.business_settings.create({ data: { key, value } });
    clearBusinessSettingsCache();
  }
  async function newUser() {
    const user = await prisma.users.create({
      data: {
        f_name: 'Wallet',
        l_name: 'Test',
        phone: `+97250${randomInt(1e8, 1e9)}`,
        status: true,
      },
    });
    return {
      id: Number(user.id),
      token: jwt.sign({ id: Number(user.id), role: 'customer' }, TEST_JWT_SECRET),
    };
  }
  async function post(path: string, body: unknown, token?: string) {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }
  const addFund = (token: string, amount: unknown) =>
    post('/wallet/add-fund', { amount, callback: 'gizra://wallet-result' }, token);
  async function startTopUp(amount: number, user?: { id: number; token: string }) {
    const u = user ?? (await newUser());
    const res = await addFund(u.token, amount);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const paymentId = new URL(res.body.redirect_link).searchParams.get('payment_id')!;
    return { ...u, paymentId, amount };
  }
  type TopUp = Awaited<ReturnType<typeof startTopUp>>;
  const params = (t: TopUp, over: Record<string, string> = {}) => {
    const p: Record<string, string> = {
      Order: t.paymentId,
      Id: `${t.id}001`,
      CCode: '0',
      Amount: String(t.amount),
      Coin: '1',
      Masof: MASOF,
      ...over,
    };
    return { ...p, Sign: over.Sign ?? `sign-${p.Order}-${p.Id}` };
  };
  const notify = async (t: TopUp, over?: Record<string, string>) =>
    (await fetch(`${base}/notify?${new URLSearchParams(params(t, over))}`)).status;
  const success = async (t: TopUp) =>
    (
      await fetch(
        `${base}/success?payment_id=${t.paymentId}&${new URLSearchParams(params(t))}`
      )
    ).text();

  async function state(t: { id: number; paymentId: string }) {
    const [pr] = await prisma.$queryRaw<
      Array<{ is_paid: boolean; attribute_id: string }>
    >`SELECT is_paid, attribute_id FROM payment_requests WHERE id = ${t.paymentId}`;
    const [wp, user, credits, reviews] = await Promise.all([
      prisma.wallet_payments.findUniqueOrThrow({ where: { id: BigInt(pr.attribute_id) } }),
      prisma.users.findUniqueOrThrow({ where: { id: BigInt(t.id) } }),
      prisma.wallet_transactions.count({
        where: { user_id: t.id, transaction_type: 'add_fund' },
      }),
      prisma.$queryRaw<Array<{ exception_type: string }>>`
        SELECT exception_type FROM hyp_payment_financial_exceptions
        WHERE payment_request_id = ${t.paymentId}`,
    ]);
    return {
      paid: pr.is_paid,
      topUp: wp.payment_status,
      balance: Number(user.wallet_balance),
      credits,
      exceptions: reviews.map((r) => r.exception_type),
    };
  }
  const CREDITED = (balance: number) => ({
    paid: true, topUp: 'paid', balance, credits: 1, exceptions: [] as string[],
  });
  const UNPAID = (topUp = 'pending') => ({
    paid: false, topUp, balance: 0, credits: 0, exceptions: [] as string[],
  });

  await setting('wallet_status', '1');
  await setting('add_fund_status', '1');
  await setting('digital_payment', JSON.stringify({ status: 1 }));
  await setting('guest_checkout_status', '1');
  await setting('take_away', '1');
  await setting('instant_order', '1');

  let failed = 0;
  async function test(name: string, fn: () => Promise<void>) {
    verifyMode = 'ok';
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      failed += 1;
      console.log(`  ✗ ${name}\n`, e);
    }
  }

  await test('successful top-up is credited', async () => {
    const t = await startTopUp(50.25);
    assert.match(await success(t), /flag=success/);
    assert.deepStrictEqual(await state(t), CREDITED(50.25));
  });

  await test('repeated and concurrent callbacks credit once', async () => {
    const t = await startTopUp(30);
    await Promise.all([notify(t), success(t), notify(t), success(t)]);
    await notify(t);
    await reconcileWalletTopUps();
    assert.deepStrictEqual(await state(t), CREDITED(30));
  });

  await test('second charge on one top-up is flagged, not credited', async () => {
    const t = await startTopUp(30);
    await notify(t);
    await notify(t, { Id: `${t.id}002` });
    assert.deepStrictEqual(await state(t), {
      ...CREDITED(30),
      exceptions: ['duplicate_successful_charge'],
    });
  });

  await test('declined payment is not credited; late decline cannot undo a credit', async () => {
    const t = await startTopUp(20);
    await notify(t, { CCode: '33' });
    await reconcileWalletTopUps();
    assert.deepStrictEqual(await state(t), UNPAID('failed'));
    await notify(t);
    await fetch(`${base}/failed?${new URLSearchParams(params(t, { CCode: '33' }))}`);
    assert.deepStrictEqual(await state(t), CREDITED(20));
  });

  await test('forged callback (HYP VERIFY rejects) is not credited', async () => {
    const t = await startTopUp(20);
    await notify(t, { Sign: 'forged-signature' });
    await reconcileWalletTopUps();
    assert.deepStrictEqual(await state(t), UNPAID());
  });

  await test('amount, currency, reference and owner mismatches are not credited', async () => {
    const amount = await startTopUp(20);
    assert.strictEqual(await notify(amount, { Amount: '2' }), 400);
    assert.deepStrictEqual(await state(amount), UNPAID());

    // Inside the 0.02 tolerance used for orders, but not exact.
    const cent = await startTopUp(20);
    assert.strictEqual(await notify(cent, { Amount: '19.99' }), 400);
    assert.deepStrictEqual(await state(cent), {
      ...UNPAID(), exceptions: ['manual_review_required'],
    });

    const coin = await startTopUp(20);
    assert.strictEqual(await notify(coin, { Coin: '2' }), 400);
    assert.deepStrictEqual(await state(coin), UNPAID());

    const ref = await startTopUp(20);
    const other = await startTopUp(20);
    await fetch(`${base}/success?payment_id=${ref.paymentId}&${new URLSearchParams(params(other))}`);
    assert.deepStrictEqual(await state(ref), UNPAID());

    const owner = await startTopUp(20);
    await prisma.$executeRaw`UPDATE payment_requests SET payer_id = '1' WHERE id = ${owner.paymentId}`;
    assert.strictEqual(await notify(owner), 400);
    assert.strictEqual((await state(owner)).balance, 0);
  });

  await test('failure while crediting rolls back, then the worker recovers it', async () => {
    const t = await startTopUp(40);
    await prisma.$executeRawUnsafe(`CREATE FUNCTION wt_fail() RETURNS trigger AS
      $$ BEGIN RAISE EXCEPTION 'simulated crash'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER wt_fail BEFORE INSERT ON wallet_transactions
      FOR EACH ROW EXECUTE FUNCTION wt_fail()`);
    try {
      assert.strictEqual(await notify(t), 400);
      assert.deepStrictEqual(await state(t), UNPAID());
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER wt_fail ON wallet_transactions');
      await prisma.$executeRawUnsafe('DROP FUNCTION wt_fail()');
    }
    await Promise.all([reconcileWalletTopUps(), reconcileWalletTopUps()]);
    assert.deepStrictEqual(await state(t), CREDITED(40));
  });

  await test('HYP VERIFY outage is retried by the worker', async () => {
    const t = await startTopUp(15);
    verifyMode = 'down';
    await notify(t).catch(() => undefined);
    await reconcileWalletTopUps();
    assert.deepStrictEqual(await state(t), UNPAID());
    verifyMode = 'ok';
    await reconcileWalletTopUps();
    assert.deepStrictEqual(await state(t), CREDITED(15));
  });

  await test('paid but uncredited top-up is recovered; ambiguous one goes to review', async () => {
    const markPaid = async (t: TopUp) => {
      await prisma.$executeRaw`UPDATE payment_requests SET is_paid = true, transaction_id = ${`legacy-${t.id}`}
        WHERE id = ${t.paymentId}`;
      await prisma.$executeRaw`UPDATE wallet_payments SET payment_status = 'paid' WHERE id =
        (SELECT attribute_id::bigint FROM payment_requests WHERE id = ${t.paymentId})`;
    };
    const lost = await startTopUp(12);
    await markPaid(lost);
    const maybe = await startTopUp(13);
    await markPaid(maybe);
    await prisma.wallet_transactions.create({
      data: {
        user_id: maybe.id, transaction_id: 'legacy-credit', credit: 13,
        transaction_type: 'add_fund', created_at: new Date(),
      },
    });
    await reconcileWalletTopUps();
    await reconcileWalletTopUps();
    assert.deepStrictEqual(await state(lost), CREDITED(12));
    const m = await state(maybe);
    assert.deepStrictEqual([m.credits, m.balance], [1, 0]);
    assert.deepStrictEqual(m.exceptions, ['manual_review_required']);
  });

  await test('settings block new top-ups but not payments already started', async () => {
    const t = await startTopUp(25);
    await setting('add_fund_status', '0');
    assert.strictEqual((await addFund(t.token, 25)).status, 403);
    await setting('add_fund_status', '1');
    await setting('wallet_status', '0');
    assert.strictEqual((await addFund(t.token, 25)).status, 403);
    await notify(t);
    await setting('wallet_status', '1');
    assert.deepStrictEqual(await state(t), CREDITED(25));
  });

  await test('amount validation', async () => {
    const u = await newUser();
    for (const bad of [0, -5, 0.001, 10.555, '10.555', 1000000, 'abc', null]) {
      assert.strictEqual((await addFund(u.token, bad)).status, 403, String(bad));
    }
    for (const good of [0.01, 19.99, 0.29, 1.15, 999999.99]) {
      assert.strictEqual((await addFund(u.token, good)).status, 200, String(good));
    }
  });

  await test('hosted payment page opens for a top-up', async () => {
    const t = await startTopUp(10);
    const res = await fetch(`${base}/pay?payment_id=${t.paymentId}`, { redirect: 'manual' });
    assert.strictEqual(res.status, 302);
  });

  // --- checkout ---
  const now = new Date();
  const restaurant = await prisma.restaurants.create({
    data: {
      name: 'Wallet Test', phone: `050${randomInt(1e6, 1e7)}`, vendor_id: 1,
      status: true, active: true, take_away: true, created_at: now, updated_at: now,
    },
  });
  await prisma.restaurant_schedule.createMany({
    data: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      restaurant_id: Number(restaurant.id), day,
      opening_time: new Date('1970-01-01T00:00:00Z'),
      closing_time: new Date('1970-01-01T23:59:59Z'),
    })),
  });
  const food = await prisma.food.create({
    data: {
      name: 'Test dish', price: 30, restaurant_id: Number(restaurant.id), status: true,
      available_time_starts: new Date('1970-01-01T00:00:00Z'),
      available_time_ends: new Date('1970-01-01T23:59:59Z'),
      created_at: now, updated_at: now,
    },
  });
  const order = {
    restaurant_id: Number(restaurant.id), payment_method: 'wallet', order_type: 'take_away',
    distance: 0, is_buy_now: true,
    cart: [{ item_id: Number(food.id), quantity: 1, price: 30 }],
  };

  await test('guest wallet checkout is rejected before order creation', async () => {
    const before = await prisma.orders.count();
    const res = await post('/order/place', { ...order, is_guest: true, guest_id: 987654 });
    assert.strictEqual(res.status, 401, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'payment_method');
    assert.strictEqual(await prisma.orders.count(), before);
  });

  await test('registered wallet checkout debits once and rejects low balance', async () => {
    const u = await newUser();
    await createWalletTransaction(prisma, {
      userId: u.id, amount: 50, transactionType: 'add_fund_by_admin', reference: `test-${u.id}`,
    });
    const res = await post('/order/place', order, u.token);
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    const placed = await prisma.orders.findFirstOrThrow({ where: { user_id: u.id } });
    assert.strictEqual(placed.payment_status, 'paid');
    const total = Number(placed.order_amount);
    assert.ok(total >= 30);
    const user = await prisma.users.findUniqueOrThrow({ where: { id: BigInt(u.id) } });
    assert.strictEqual(Number(user.wallet_balance), 50 - total);

    assert.strictEqual((await post('/order/place', order, u.token)).status, 203);
    assert.strictEqual(await prisma.orders.count({ where: { user_id: u.id } }), 1);
  });

  console.log(failed ? `\n${failed} test(s) failed` : '\nAll wallet top-up checks passed.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
