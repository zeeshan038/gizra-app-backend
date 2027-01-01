/**
 * Customer wallet Phase 3 — admin credit/debit, promotional expiry, bulk credit, audit.
 * Run: npm run test:customer-wallet-admin (setup: docs/FLUTTER_WALLET.md, "Backend regression test")
 */
import { allowedPorts, TEST_JWT_SECRET } from './lib/walletTestEnv';
import assert from 'assert';
import { randomInt, randomUUID } from 'crypto';
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import jwt from 'jsonwebtoken';
import prisma from '../src/config/database';
import '../src/middlewares/verifyConsumer'; // declares req.user for ts-node
import customerRoutes from '../src/routes/admin/customers';
import { reconcileUserWalletBuckets } from '../src/utils/customerWallet/customerWalletService';
import { expireDueWalletCreditBuckets } from '../src/utils/customerWallet/expiryWorker';

const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

async function main() {
  const app = express();
  app.use(express.json());
  app.use('/c', customerRoutes);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  allowedPorts.add(port);

  const newAdmin = async (role: number) => {
    const a = await prisma.admins.create({
      data: { email: `${randomUUID()}@test.local`, password: 'x', role_id: role, f_name: 'Ada' },
    });
    return { id: Number(a.id), token: jwt.sign({ id: Number(a.id), role_id: String(role) }, TEST_JWT_SECRET) };
  };
  const admin = await newAdmin(1);
  const staff = await newAdmin(2);
  const call = async (method: string, path: string, body?: unknown, token = admin.token) => {
    const res = await fetch(`http://127.0.0.1:${port}/c${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const post = (path: string, body: unknown, token?: string) => call('POST', path, body, token);
  const newUser = async (over: object = {}) => {
    const u = await prisma.users.create({
      data: { f_name: 'W', phone: `+97250${randomInt(1e8, 1e9)}`, status: true, ...over },
    });
    return Number(u.id);
  };
  const balance = async (id: number) => {
    const { match, walletBalanceMilli } = await reconcileUserWalletBuckets(prisma, id);
    assert.ok(match, 'balance must equal the sum of credit buckets');
    return Number(walletBalanceMilli) / 1000;
  };
  const change = (id: number, kind: 'credit' | 'debit', body: object, token?: string) =>
    post(`/${id}/wallet/${kind}`, { reason: 'goodwill', idempotency_key: randomUUID(), ...body }, token);
  const wallet = async (id: number) => (await call('GET', `/${id}/wallet`)).body.data;
  const audit = (action: string, id: number) =>
    prisma.logs.findMany({
      where: { action_type: action, after_state: { contains: `"customer_id":${id},` } },
    });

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

  await test('credit and debit update balance, history and audit', async () => {
    const u = await newUser();
    const expires = inDays(5);
    assert.strictEqual((await change(u, 'credit', { amount: 30 })).status, 200);
    const promo = await change(u, 'credit', {
      amount: 10.55, credit_type: 'promotional', expires_at: expires, reason: 'promo week',
    });
    assert.strictEqual(promo.body.data.balance_after, 40.55);
    assert.strictEqual((await change(u, 'debit', { amount: 12, reason: 'correction' })).status, 200);
    assert.strictEqual(await balance(u), 28.55);
    const w = await wallet(u);
    // The debit used the expiring credit first.
    assert.deepStrictEqual(
      [w.wallet_balance, w.available_balance, w.permanent_balance, w.expiring_balance],
      [28.55, 28.55, 28.55, 0]
    );
    const { data } = (await call('GET', `/wallet/report?customer_id=${u}`)).body.data;
    const row = data.find((r: any) => r.transaction_type === 'promotional_credit');
    assert.deepStrictEqual(
      [row.created_by_admin_id, row.created_by_admin, row.reason, row.expires_at, row.reference],
      [admin.id, 'Ada', 'promo week', expires, null]
    );
    const debit = data.find((r: any) => r.transaction_type === 'debit_by_admin');
    assert.deepStrictEqual([debit.debit, debit.reason], [12, 'correction']);
    assert.strictEqual((await audit('wallet_debit', u)).length, 1);
  });

  await test('invalid requests change nothing', async () => {
    const u = await newUser();
    const promo = { amount: 5, credit_type: 'promotional' };
    const bad = await Promise.all([
      change(u, 'credit', { amount: 5, reason: '  ' }),
      change(u, 'credit', { amount: 5, reason: undefined }),
      change(u, 'credit', { amount: 5, idempotency_key: undefined }),
      change(u, 'credit', { amount: 0 }),
      change(u, 'credit', { amount: -5 }),
      change(u, 'credit', { amount: 1.005 }),
      change(u, 'credit', { amount: 5, expires_at: inDays(1) }),
      change(u, 'credit', { ...promo, expires_at: inDays(-1) }),
      change(u, 'debit', { amount: 1 }),
    ]);
    assert.deepStrictEqual(bad.map((r) => r.status), bad.map(() => 400));
    assert.strictEqual((await change(999999999, 'credit', { amount: 5 })).status, 404);
    assert.strictEqual((await change(999999999, 'debit', { amount: 5 })).status, 404);
    assert.strictEqual(await balance(u), 0);
    assert.strictEqual((await audit('wallet_credit', u)).length, 0);
  });

  await test('concurrent retries apply once; key reuse for another change is 409', async () => {
    const u = await newUser();
    const body = { amount: 20, idempotency_key: randomUUID() };
    const all = await Promise.all([1, 2, 3, 4].map(() => change(u, 'credit', body)));
    assert.strictEqual(all.filter((r) => r.body.data.duplicate === false).length, 1);
    assert.strictEqual((await change(u, 'credit', { ...body, amount: 21 })).status, 409);
    assert.strictEqual((await change(u, 'credit', { ...body, credit_type: 'promotional' })).status, 409);
    assert.strictEqual((await change(u, 'debit', body)).status, 409);
    assert.strictEqual(await balance(u), 20);
    assert.strictEqual((await audit('wallet_credit', u)).length, 1);
  });

  await test('concurrent debits never make the balance negative', async () => {
    const u = await newUser();
    await change(u, 'credit', { amount: 50 });
    const all = await Promise.all([1, 2, 3, 4].map(() => change(u, 'debit', { amount: 20 })));
    assert.deepStrictEqual(all.map((r) => r.status).sort(), [200, 200, 400, 400]);
    assert.strictEqual(all.find((r) => r.status === 400)!.body.code, 'insufficient_balance');
    assert.strictEqual(await balance(u), 10);
  });

  await test('expiry worker removes expired promo only', async () => {
    const u = await newUser();
    await change(u, 'credit', { amount: 7 });
    await change(u, 'credit', { amount: 3, credit_type: 'promotional' });
    await change(u, 'credit', { amount: 4, credit_type: 'promotional', expires_at: inDays(1) });
    assert.strictEqual((await wallet(u)).expiring_balance, 4);
    await prisma.wallet_credit_buckets.updateMany({
      where: { user_id: u, expires_at: { not: null } },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    const w = await wallet(u);
    assert.deepStrictEqual([w.wallet_balance, w.available_balance, w.pending_expiry], [14, 10, 4]);
    assert.strictEqual((await change(u, 'debit', { amount: 11 })).status, 400);
    await expireDueWalletCreditBuckets();
    assert.strictEqual(await balance(u), 10);
  });

  await test('balance from before credit lots is shown and can be debited', async () => {
    const u = await newUser({ wallet_balance: 15 });
    const w = await wallet(u);
    assert.deepStrictEqual([w.available_balance, w.by_source[0].credit_source], [15, 'legacy_backfill']);
    assert.strictEqual((await change(u, 'debit', { amount: 5 })).status, 200);
    assert.strictEqual(await balance(u), 10);
  });

  const preview = (body: object) => post('/wallet/bulk-credit/preview', body);
  const grant = (body: object, token?: string) =>
    post('/wallet/bulk-credit', { reason: 'zone promo', idempotency_key: randomUUID(), ...body }, token);

  await test('selected customers: preview excludes inactive, grant credits each once', async () => {
    const [a, b, off] = [await newUser(), await newUser(), await newUser({ status: false })];
    const target = { customer_ids: [b, a, a, off], amount: 12.35 };
    const p = (await preview(target)).body.data;
    assert.deepStrictEqual([p.recipient_count, p.excluded_count, p.total_amount], [2, 1, 24.7]);
    assert.strictEqual(await balance(a), 0);
    const body = {
      ...target, preview_token: p.preview_token, expires_at: inDays(3), idempotency_key: randomUUID(),
    };
    const all = await Promise.all([1, 2, 3].map(() => grant(body)));
    assert.ok(all.every((r) => r.status === 200 && r.body.data.completed), JSON.stringify(all));
    assert.strictEqual(all.reduce((n, r) => n + r.body.data.credited_now, 0), 2);
    assert.deepStrictEqual([await balance(a), await balance(b), await balance(off)], [12.35, 12.35, 0]);
    assert.strictEqual((await grant({ ...body, amount: 13 })).status, 409);
    const [log] = await audit('wallet_credit', a);
    const state = JSON.parse(log.after_state!);
    assert.deepStrictEqual(
      [Number(log.logable_id), state.reason, state.amount, state.expires_at, state.bulk_credit_id],
      [admin.id, 'zone promo', 12.35, body.expires_at, all[0].body.data.bulk_credit_id]
    );
  });

  await test('zone: a changed recipient list is refused; a retry keeps the original list', async () => {
    const zone_id = randomInt(1e6, 1e9);
    const a = await newUser({ zone_id });
    const old = (await preview({ zone_id, amount: 5 })).body.data;
    const b = await newUser({ zone_id });
    const target = { zone_id, amount: 5 };
    assert.strictEqual((await grant({ ...target, preview_token: old.preview_token })).status, 409);
    assert.strictEqual(await balance(a), 0);
    const p = (await preview(target)).body.data;
    const body = { ...target, preview_token: p.preview_token, idempotency_key: randomUUID() };
    assert.strictEqual((await grant(body)).body.data.credited_count, 2);
    const late = await newUser({ zone_id });
    const again = (await grant(body)).body.data;
    assert.deepStrictEqual([again.credited_now, again.credited_count, again.completed], [0, 2, true]);
    assert.deepStrictEqual([await balance(a), await balance(b), await balance(late)], [5, 5, 0]);
  });

  await test('an interrupted bulk grant resumes without paying anyone twice', async () => {
    const ids = [await newUser(), await newUser(), await newUser()];
    const target = { customer_ids: ids, amount: 5 };
    const p = (await preview(target)).body.data;
    const body = { ...target, preview_token: p.preview_token, idempotency_key: randomUUID() };
    // Make the ledger write fail for one customer.
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION t_fail() RETURNS trigger AS $$ BEGIN
         IF NEW.user_id = ${ids[1]} THEN RAISE EXCEPTION 'injected'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER t_fail BEFORE INSERT ON wallet_credit_buckets FOR EACH ROW EXECUTE FUNCTION t_fail()`
    );
    let first;
    try {
      first = (await grant(body)).body.data;
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER t_fail ON wallet_credit_buckets`);
    }
    assert.deepStrictEqual(
      [first.credited_count, first.failed_count, first.remaining_count, first.completed],
      [2, 1, 1, false]
    );
    assert.strictEqual(await balance(ids[1]), 0);
    const second = (await grant(body)).body.data;
    assert.deepStrictEqual([second.credited_now, second.credited_count, second.completed], [1, 3, true]);
    for (const id of ids) assert.strictEqual(await balance(id), 5);
  });

  await test('only super admins can change wallets or preview a bulk grant', async () => {
    const u = await newUser();
    const t = staff.token;
    const all = await Promise.all([
      change(u, 'credit', { amount: 5 }, t),
      change(u, 'debit', { amount: 5 }, t),
      post('/wallet/bulk-credit/preview', { customer_ids: [u], amount: 5 }, t),
      grant({ customer_ids: [u], amount: 5, preview_token: 'a'.repeat(64) }, t),
    ]);
    assert.deepStrictEqual(all.map((r) => r.status), [403, 403, 403, 403]);
    assert.strictEqual((await call('GET', `/${u}/wallet`, undefined, t)).status, 200);
    assert.strictEqual(await balance(u), 0);
  });

  console.log(failed ? `\n${failed} test(s) failed` : '\nAll admin wallet checks passed.');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
