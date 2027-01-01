/**
 * Customer wallet Phase 4 — Apple Pay / Google Pay top-ups, gift codes, full wallet payment only.
 * Uses a local fake HYP server. Run: npm run test:customer-wallet-gift-native
 * Setup: docs/FLUTTER_WALLET.md, "Backend regression test".
 */
import { allowedPorts, TEST_JWT_SECRET } from './lib/walletTestEnv';
import assert from 'assert';
import { randomInt, randomUUID } from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';

const HOSTED_MASOF = '0010000000';
const NATIVE_MASOF = '0010000099'; // Separate wallet terminal, as HYP_NATIVE_WALLET_MASOF allows.

type Reply = Record<string, string> | 'drop' | 'garbage';
let soft: (q: URLSearchParams) => Reply = () => ({});
let verifyOk = true;
let charges = 0;
const uniq = `s${Date.now()}`;
const hyp = http.createServer((req, res) => {
  const q = new URL(req.url ?? '/', 'http://hyp').searchParams;
  if (q.get('What') === 'SIGN') return void res.end(`signature=fake&Order=${q.get('Order')}`);
  if (q.get('What') === 'VERIFY') return void res.end(`CCode=${verifyOk ? '0' : '902'}`);
  charges += 1;
  const reply = soft(q);
  if (reply === 'drop') return void req.socket.destroy();
  if (reply === 'garbage') return void res.end('<html>error</html>');
  res.end(new URLSearchParams(reply).toString());
});
const approve = (over: Record<string, string> = {}) => (q: URLSearchParams): Reply => ({
  CCode: '0', Id: String(randomInt(1e8, 1e9)), Order: q.get('Order')!, Amount: q.get('Amount')!,
  Coin: q.get('Coin')!, Masof: q.get('Masof')!, ...over,
});

const listen = (s: http.Server) =>
  new Promise<number>((r) =>
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      allowedPorts.add(port);
      r(port);
    })
  );

async function main() {
  Object.assign(process.env, {
    HYP_BASE_URL: `http://127.0.0.1:${await listen(hyp)}/`,
    HYP_MASOF: HOSTED_MASOF, HYP_PASSP: 'test', HYP_API_KEY: 'test',
    HYP_NATIVE_WALLET_MASOF: NATIVE_MASOF, HYP_NATIVE_WALLET_CHECKOUT: '1',
    HYP_NATIVE_WALLET_SKIP_TERMINAL_GUARD: '1', HYP_GOOGLE_PAY_ENVIRONMENT: 'TEST',
    HYP_GOOGLE_MERCHANT_ID: 'test', HYP_FINANCIAL_SUCCESS_CCODES: '0',
    API_PUBLIC_URL: 'http://127.0.0.1',
  });
  const express = (await import('express')).default;
  const jwt = (await import('jsonwebtoken')).default;
  const prisma = (await import('../src/config/database')).default;
  const { clearBusinessSettingsCache } = await import('../src/utils/consumer/businessSettings');
  const { reconcileWalletTopUps } = await import('../src/utils/payment/walletTopUpReconciliation');
  const { reconcileUnresolvedNativeWalletAttempts } = await import(
    '../src/utils/payment/paymentReconciliationWorker'
  );
  const { reconcileUserWalletBuckets } = await import(
    '../src/utils/customerWallet/customerWalletService'
  );
  const { expireDueWalletCreditBuckets } = await import('../src/utils/customerWallet/expiryWorker');

  const app = express();
  app.use(express.json());
  app.use('/wallet', (await import('../src/routes/consumer/wallet')).default);
  app.use('/order', (await import('../src/routes/consumer/order')).default);
  app.use('/admin/customers', (await import('../src/routes/admin/customers')).default);
  app.use('/admin/pay', (await import('../src/routes/admin/payment-reliability')).default);
  const base = `http://127.0.0.1:${await listen(http.createServer(app))}`;

  const call = async (
    method: string, path: string, token: string, body?: unknown, headers: object = {}
  ) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const setting = async (key: string, value: string) => {
    await prisma.business_settings.deleteMany({ where: { key } });
    await prisma.business_settings.create({ data: { key, value } });
    clearBusinessSettingsCache();
  };
  const newUser = async (over: object = {}) => {
    const u = await prisma.users.create({
      data: { f_name: 'W', phone: `+97250${randomInt(1e8, 1e9)}`, status: true, ...over },
    });
    const id = Number(u.id);
    return { id, token: jwt.sign({ id, role: 'customer' }, TEST_JWT_SECRET) };
  };
  type User = Awaited<ReturnType<typeof newUser>>;
  const newAdmin = async (role: number) => {
    const a = await prisma.admins.create({
      data: { email: `${randomUUID()}@test.local`, password: 'x', role_id: role },
    });
    return jwt.sign({ id: Number(a.id), role_id: String(role) }, TEST_JWT_SECRET);
  };
  const admin = await newAdmin(1);
  const staff = await newAdmin(2);
  const balance = async (id: number) => {
    const { match, walletBalanceMilli } = await reconcileUserWalletBuckets(prisma, id);
    assert.ok(match, 'balance must equal the sum of credit buckets');
    return Number(walletBalanceMilli) / 1000;
  };

  await setting('wallet_status', '1');
  await setting('add_fund_status', '1');
  await setting('digital_payment', JSON.stringify({ status: 1 }));

  let failed = 0;
  const test = async (name: string, fn: () => Promise<void>) => {
    soft = approve();
    verifyOk = true;
    charges = 0;
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (e) {
      failed += 1;
      console.log(`  ✗ ${name}\n`, e);
    }
  };

  console.log('Apple Pay / Google Pay top-up');
  const start = async (u: User, amount = 20) => {
    const res = await call('POST', '/wallet/native-top-up', u.token, { amount });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    return res.body.payment_request_id as string;
  };
  const token = () => JSON.stringify({ paymentData: { data: randomUUID() } });
  const pay = (u: User, id: string, walletToken = token(), key?: string) =>
    call(
      'POST', '/wallet/native-top-up/pay', u.token,
      { payment_request_id: id, wallet_type: 'apple_pay', wallet_token: walletToken },
      key ? { 'idempotency-key': key } : {}
    );
  const status = async (u: User, id: string) =>
    (await call('GET', `/order/payment-status?payment_request_id=${id}`, u.token)).body
      .payment_status;
  const exceptions = (id: string) =>
    prisma.$queryRaw<Array<{ exception_type: string }>>`
      SELECT exception_type FROM hyp_payment_financial_exceptions WHERE payment_request_id = ${id}`;
  const credits = (u: User) =>
    prisma.wallet_transactions.count({ where: { user_id: u.id, transaction_type: 'add_fund' } });

  await test('approved charge credits the exact amount once, on the wallet terminal', async () => {
    const u = await newUser();
    let sent: URLSearchParams | undefined;
    soft = (q) => ((sent = q), approve()(q));
    const id = await start(u, 25.5);
    assert.strictEqual(await status(u, id), 'awaiting_payment');
    const res = await pay(u, id);
    assert.deepStrictEqual([res.status, res.body.payment_status], [200, 'confirmed']);
    assert.ok(!('order_id' in res.body));
    assert.deepStrictEqual(
      ['Masof', 'Amount', 'Coin', 'Order'].map((k) => sent!.get(k)), [NATIVE_MASOF, '25.5', '1', id]
    );
    assert.strictEqual((await pay(u, id)).status, 200);
    await reconcileWalletTopUps();
    assert.deepStrictEqual([await balance(u.id), await credits(u), charges], [25.5, 1, 1]);
    assert.strictEqual(await status(u, id), 'confirmed');
  });

  await test('concurrent submits charge and credit once', async () => {
    const u = await newUser();
    const id = await start(u);
    const t = token();
    await Promise.all([pay(u, id, t), pay(u, id, t), pay(u, id), pay(u, id)]);
    assert.deepStrictEqual([await balance(u.id), charges], [20, 1]);
  });

  await test('declined charge is not credited and can be retried', async () => {
    const u = await newUser();
    const id = await start(u);
    soft = approve({ CCode: '33' });
    const res = await pay(u, id, token(), 'k1');
    assert.deepStrictEqual([res.status, res.body.payment_status], [402, 'failed']);
    assert.strictEqual(await status(u, id), 'failed');
    assert.strictEqual((await pay(u, id, token(), 'k1')).status, 402);
    assert.strictEqual(charges, 1);
    soft = approve();
    assert.strictEqual((await pay(u, id, token(), 'k2')).status, 200);
    assert.strictEqual(await balance(u.id), 20);
  });

  await test('amount, currency, reference or terminal mismatch is never credited or retried', async () => {
    const mismatches: Record<string, string>[] = [
      { Amount: '2' }, { Amount: '19.99' }, { Coin: '2' }, { Order: randomUUID() },
      { Masof: '0010000001' },
    ];
    for (const bad of mismatches) {
      const u = await newUser();
      const id = await start(u);
      soft = approve(bad);
      const res = await pay(u, id);
      assert.deepStrictEqual([res.status, res.body.payment_status], [202, 'unresolved'], JSON.stringify(bad));
      soft = approve();
      assert.strictEqual((await pay(u, id)).status, 202);
      await reconcileWalletTopUps();
      await reconcileWalletTopUps();
      assert.strictEqual(await balance(u.id), 0);
      assert.strictEqual((await exceptions(id)).length, 1, JSON.stringify(bad));
    }
    assert.strictEqual(charges, 5);
  });

  await test('another customer or an order endpoint cannot use a top-up payment', async () => {
    const [u, other] = [await newUser(), await newUser()];
    const id = await start(u);
    assert.strictEqual((await pay(other, id)).status, 403);
    const viaOrder = await call('POST', '/order/hyperpay/native-wallet', u.token, {
      payment_request_id: id, wallet_type: 'apple_pay', wallet_token: token(),
    });
    assert.strictEqual(viaOrder.status, 400);
    assert.strictEqual(charges, 0);
  });

  await test('lost response stays pending, blocks a second charge, and staff can settle it', async () => {
    for (const reply of ['drop', 'garbage'] as const) {
      const u = await newUser();
      const id = await start(u);
      soft = () => reply;
      assert.strictEqual((await pay(u, id)).body.payment_status, 'unresolved');
      const before = charges;
      assert.strictEqual((await pay(u, id)).body.payment_status, 'unresolved');
      assert.strictEqual(charges, before);
      await reconcileUnresolvedNativeWalletAttempts();
      await reconcileUnresolvedNativeWalletAttempts();
      assert.strictEqual(await status(u, id), 'unresolved');
      assert.strictEqual((await exceptions(id)).length, 1);

      const [{ id: attempt }] = await prisma.$queryRaw<Array<{ id: bigint }>>`
        SELECT id FROM hyp_native_wallet_attempts WHERE payment_request_id = ${id}`;
      const resolve = (t: string) =>
        call('POST', '/admin/pay/native-wallet-resolve', t, {
          attempt_id: String(attempt), resolution: 'confirm_paid', hyp_transaction_id: `m${attempt}`,
        });
      assert.strictEqual((await resolve(staff)).status, 403);
      assert.strictEqual((await resolve(admin)).status, 200);
      assert.strictEqual((await resolve(admin)).status, 409);
      assert.deepStrictEqual([await balance(u.id), await status(u, id)], [20, 'confirmed']);
    }
  });

  await test('failure while crediting is finished by the worker without a new charge', async () => {
    const u = await newUser();
    const id = await start(u);
    await prisma.$executeRawUnsafe(`CREATE FUNCTION gn_fail() RETURNS trigger AS
      $$ BEGIN RAISE EXCEPTION 'injected'; END $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER gn_fail BEFORE INSERT ON wallet_transactions
      FOR EACH ROW EXECUTE FUNCTION gn_fail()`);
    try {
      assert.strictEqual((await pay(u, id)).status, 202);
      assert.deepStrictEqual([await balance(u.id), await status(u, id)], [0, 'unresolved']);
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER gn_fail ON wallet_transactions');
      await prisma.$executeRawUnsafe('DROP FUNCTION gn_fail()');
    }
    await Promise.all([reconcileWalletTopUps(), reconcileWalletTopUps()]);
    await reconcileUnresolvedNativeWalletAttempts();
    assert.deepStrictEqual([await balance(u.id), await credits(u), charges], [20, 1, 1]);
    assert.strictEqual(await status(u, id), 'confirmed');
  });

  await test('signed response is credited only after VERIFY passes', async () => {
    const u = await newUser();
    const id = await start(u);
    soft = approve({ Sign: 'signature-123456', Masof: HOSTED_MASOF });
    process.env.HYP_NATIVE_WALLET_MASOF = '';
    try {
      verifyOk = false;
      assert.strictEqual((await pay(u, id)).status, 202);
      await reconcileWalletTopUps();
      assert.strictEqual(await balance(u.id), 0);
      verifyOk = true;
      await reconcileWalletTopUps();
      assert.strictEqual(await balance(u.id), 20);
    } finally {
      process.env.HYP_NATIVE_WALLET_MASOF = NATIVE_MASOF;
    }
  });

  await test('a charge interrupted by a restart becomes unresolved', async () => {
    const u = await newUser();
    const id = await start(u);
    await prisma.$executeRaw`INSERT INTO hyp_native_wallet_attempts
      (payment_request_id, user_id, wallet_type, wallet_token_fingerprint, attempt_status, created_at)
      VALUES (${id}, ${String(u.id)}, 'apple_pay', ${randomUUID()}, 'in_progress', NOW() - INTERVAL '10 minutes')`;
    assert.strictEqual(await status(u, id), 'unresolved');
    await reconcileWalletTopUps();
    assert.strictEqual((await pay(u, id)).status, 202);
    assert.strictEqual(charges, 0);
  });

  await test('wallet settings and server flag are enforced on start and pay', async () => {
    const u = await newUser();
    const id = await start(u);
    const blocked = async () => {
      const s = await call('POST', '/wallet/native-top-up', u.token, { amount: 5 });
      assert.deepStrictEqual([s.status, (await pay(u, id)).status], [403, 403]);
    };
    for (const key of ['wallet_status', 'add_fund_status']) {
      await setting(key, '0');
      await blocked();
      await setting(key, '1');
    }
    await setting('digital_payment', JSON.stringify({ status: 0 }));
    await blocked();
    await setting('digital_payment', JSON.stringify({ status: 1 }));
    process.env.HYP_NATIVE_WALLET_CHECKOUT = '0';
    await blocked();
    process.env.HYP_NATIVE_WALLET_CHECKOUT = '1';
    for (const amount of [0, -1, 1.005, 1000000]) {
      assert.strictEqual((await call('POST', '/wallet/native-top-up', u.token, { amount })).status, 403);
    }
    assert.strictEqual(charges, 0);
  });

  console.log('Gift codes');
  const GC = '/admin/customers/wallet/gift-codes';
  const newCode = () => `GIFT-${randomInt(1e8, 1e9)}`;
  const create = (over: object = {}, t = admin) =>
    call('POST', GC, t, { code: newCode(), credit_amount: 10, usage_limit: 5, ...over });
  const make = async (over: object = {}) => {
    const res = await create(over);
    assert.strictEqual(res.status, 201, JSON.stringify(res.body));
    return res.body.data as { id: string; code: string };
  };
  const redeem = (u: User, code: string) =>
    call('POST', '/wallet/gift-codes/redeem', u.token, { code });

  await test('permanent and expiring codes credit the wallet and appear in history', async () => {
    const u = await newUser();
    const [a, b] = [await make(), await make({ credit_amount: 5.25, credit_valid_days: 30 })];
    const first = await redeem(u, ` ${a.code.toLowerCase()} `);
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    assert.deepStrictEqual(
      [first.body.data.amount, first.body.data.wallet_balance, first.body.data.credit_expires_at],
      [10, 10, null]
    );
    const second = (await redeem(u, b.code)).body.data;
    const days = (new Date(second.credit_expires_at).getTime() - Date.now()) / 86_400_000;
    assert.ok(days > 29.9 && days <= 30);
    assert.strictEqual(await balance(u.id), 15.25);
    const history = await call('GET', '/wallet/transactions?type=gift_code', u.token);
    assert.deepStrictEqual(history.body.data.map((r: any) => r.reference), [b.code, a.code]);
    await prisma.wallet_credit_buckets.updateMany({
      where: { user_id: u.id, expires_at: { not: null } },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    await expireDueWalletCreditBuckets();
    assert.strictEqual(await balance(u.id), 10);
  });

  await test('same customer cannot redeem twice, even concurrently', async () => {
    const u = await newUser();
    const { code } = await make();
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => redeem(u, code)));
    assert.deepStrictEqual(all.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
    assert.strictEqual((await redeem(u, code)).body.code, 'already_redeemed');
    assert.strictEqual(await balance(u.id), 10);
  });

  await test('usage limit holds under concurrent redemption', async () => {
    const { id, code } = await make({ usage_limit: 3 });
    const users = await Promise.all(Array.from({ length: 8 }, () => newUser()));
    const all = await Promise.all(users.map((u) => redeem(u, code)));
    assert.strictEqual(all.filter((r) => r.status === 200).length, 3);
    assert.ok(all.every((r) => r.status === 200 || r.body.code === 'usage_limit_reached'));
    const detail = (await call('GET', `${GC}/${id}`, admin)).body.data;
    assert.deepStrictEqual(
      [detail.redemption_count, detail.total_credited, detail.state], [3, 30, 'used_up']
    );
    const list = (await call('GET', `${GC}/${id}/redemptions`, admin)).body.data;
    assert.strictEqual(list.total, 3);
  });

  await test('eligibility, zone, expiry, disable and wallet setting are enforced', async () => {
    const zone_id = randomInt(1e6, 1e9);
    await prisma.$executeRaw`INSERT INTO zones (id, name, coordinates)
      VALUES (${BigInt(zone_id)}, ${`z${zone_id}`}, '((0,0),(0,1),(1,1))'::polygon)`;
    const [inZone, outside] = [await newUser({ zone_id }), await newUser()];
    const zoned = await make({ zone_id });
    assert.strictEqual((await redeem(outside, zoned.code)).body.code, 'not_eligible');
    assert.strictEqual((await redeem(inZone, zoned.code)).status, 200);

    const invited = await make({ customer_ids: [inZone.id, inZone.id] });
    assert.strictEqual((await redeem(outside, invited.code)).body.code, 'not_eligible');
    assert.strictEqual((await redeem(inZone, invited.code)).status, 200);

    const old = await make({ expires_at: new Date(Date.now() + 60_000).toISOString() });
    await prisma.wallet_gift_codes.update({
      where: { id: BigInt(old.id) }, data: { expires_at: new Date(Date.now() - 1000) },
    });
    assert.strictEqual((await redeem(outside, old.code)).body.code, 'code_expired');

    const off = await make();
    const toggle = (status: boolean) => call('PATCH', `${GC}/${off.id}/status`, admin, { status });
    await toggle(false);
    assert.strictEqual((await redeem(outside, off.code)).body.code, 'invalid_code');
    await toggle(true);
    await setting('wallet_status', '0');
    assert.strictEqual((await redeem(outside, off.code)).body.code, 'wallet_disabled');
    await setting('wallet_status', '1');
    assert.strictEqual(await balance(outside.id), 0);
    assert.strictEqual((await redeem(outside, off.code)).status, 200);
    assert.strictEqual(
      await prisma.logs.count({ where: { model: 'wallet_gift_codes', model_id: Number(off.id) } }), 3
    );
  });

  await test('guessing is throttled; guests cannot redeem', async () => {
    const u = await newUser();
    for (let i = 0; i < 10; i += 1) assert.strictEqual((await redeem(u, newCode())).status, 404);
    const { code } = await make();
    assert.strictEqual((await redeem(u, code)).status, 429);
    const { issueGuestJwt } = await import('../src/utils/consumer/guestAuth');
    const guest = { id: 0, token: issueGuestJwt(5n) };
    assert.strictEqual((await redeem(guest, code)).status, 401);
  });

  await test('admin: validation, search and super admin only', async () => {
    const { id, code } = await make({ description: `summer ${uniq}` });
    const bad = [
      { code: 'abc' }, { code: 'BAD CODE!' }, { credit_amount: 0 }, { credit_amount: 1.005 },
      { usage_limit: 0 }, { usage_limit: undefined }, { credit_valid_days: 0 },
      { expires_at: new Date(Date.now() - 1000).toISOString() }, { customer_ids: [999999999] },
      { zone_id: 1 },
    ];
    for (const over of bad) assert.strictEqual((await create(over)).status, 400, JSON.stringify(over));
    assert.strictEqual((await create({ code: code.toLowerCase() })).status, 409);
    const found = (await call('GET', `${GC}?search=${uniq}`, admin)).body.data;
    assert.deepStrictEqual([found.total, found.data[0].code], [1, code]);
    const denied = await Promise.all([
      create({}, staff), call('GET', GC, staff), call('GET', `${GC}/${id}`, staff),
      call('GET', `${GC}/${id}/redemptions`, staff),
      call('PATCH', `${GC}/${id}/status`, staff, { status: false }),
    ]);
    assert.deepStrictEqual(denied.map((r) => r.status), [403, 403, 403, 403, 403]);
  });

  console.log('Full wallet payment only');
  await test('partial payment is rejected on quote, place and payment link', async () => {
    const u = await newUser();
    const order = { restaurant_id: 1, payment_method: 'wallet', order_type: 'take_away', partial_payment: true };
    for (const [path, extra] of [
      ['/order/quote', {}], ['/order/place', {}],
      ['/order/generate-payment-link', { payment_method: 'hyper_pay', callback: 'gizra://x' }],
    ] as const) {
      const res = await call('POST', path, u.token, { ...order, ...extra });
      assert.strictEqual(res.status, 400, path);
      assert.match(res.body.msg, /Partial wallet payment is not supported/, path);
    }
  });

  console.log(failed ? `\n${failed} test(s) failed` : '\nAll gift code and native top-up checks passed.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
