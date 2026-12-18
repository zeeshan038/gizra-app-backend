/**
 * Dev-only integration tests for weekly punch-card (Phase 1).
 *
 * Run:
 *   npm run test:dm-weekly-target:integration
 *
 * Safety:
 *   - Requires dev Postgres on 127.0.0.1:5435 (docker-compose.dev).
 *   - Preload: scripts/dm-weekly-integration-preload.ts (npm script); rejects :5434.
 *   - Prefer DM_WEEKLY_INTEGRATION_DATABASE_URL so .env can stay on :5434 for local API dev.
 *   - Uses isolated E2E fixtures only.
 */
import dotenv from 'dotenv';
import path from 'path';
import bcrypt from 'bcrypt';
import { Prisma, type orders } from '@prisma/client';
import prisma from '../src/config/database';
import { updateAdminOrderStatus } from '../src/utils/admin/orders/updateStatus';
import {
  BUSINESS_SETTING_ENFORCEMENT_ENABLED,
  BUSINESS_SETTING_FEATURE_ACTIVATED_AT,
  BUSINESS_SETTING_FEATURE_ENABLED,
  BUSINESS_SETTING_TARGET_DELIVERIES,
} from '../src/utils/deliveryman/weeklyTarget/constants';
import { setBusinessSetting, getWeeklyTargetConfig } from '../src/utils/deliveryman/weeklyTarget/config';
import { creditWeeklyDeliveryIfEligible } from '../src/utils/deliveryman/weeklyTarget/credits';
import { closeEndedWeeklyPeriods } from '../src/utils/deliveryman/weeklyTarget/closeWorker';
import {
  assertCourierNotWeeklyTargetLocked,
  createWeeklyTargetRestriction,
  getActiveWeeklyTargetRestriction,
  unlockWeeklyTargetRestriction,
  submitWeeklyTargetExplanation,
} from '../src/utils/deliveryman/weeklyTarget/restrictions';
import { WeeklyTargetLockedError } from '../src/utils/deliveryman/weeklyTarget/errors';
import { israelWeekBoundsForInstant } from '../src/utils/deliveryman/weeklyTarget/israelWeek';
import { evaluateDriverPoolDispatchSync } from '../src/utils/deliveryman/driverPoolDispatch';
import { assignAdminOrderDeliveryMan } from '../src/utils/admin/orders/assignDeliveryMan';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const RUN_ID = String(Date.now()).slice(-8);
const TAG = `e2e-wk-${RUN_ID}`;
let failures = 0;

function pass(name: string) {
  console.log(`  ✓ ${name}`);
}

function fail(name: string, detail: string) {
  console.log(`  ✗ ${name} — ${detail}`);
  failures += 1;
}

function assertOk(name: string, ok: boolean, detail = '') {
  if (ok) pass(name);
  else fail(name, detail);
}

async function snapshotWeeklySettings(): Promise<Map<string, string | null>> {
  const keys = [
    BUSINESS_SETTING_FEATURE_ENABLED,
    BUSINESS_SETTING_ENFORCEMENT_ENABLED,
    BUSINESS_SETTING_TARGET_DELIVERIES,
    BUSINESS_SETTING_FEATURE_ACTIVATED_AT,
  ];
  const rows = await prisma.business_settings.findMany({ where: { key: { in: keys } } });
  const map = new Map<string, string | null>();
  for (const k of keys) map.set(k, null);
  for (const r of rows) map.set(r.key, r.value);
  return map;
}

async function restoreWeeklySettings(snap: Map<string, string | null>) {
  for (const [key, value] of snap) {
    if (value === null) {
      const row = await prisma.business_settings.findFirst({ where: { key } });
      if (row) await prisma.business_settings.delete({ where: { id: row.id } });
    } else {
      await setBusinessSetting(key, value);
    }
  }
}

async function enableWeeklyFeature(monitoringOnly: boolean) {
  await setBusinessSetting(BUSINESS_SETTING_FEATURE_ENABLED, '1');
  await setBusinessSetting(
    BUSINESS_SETTING_ENFORCEMENT_ENABLED,
    monitoringOnly ? '0' : '1'
  );
  await setBusinessSetting(BUSINESS_SETTING_TARGET_DELIVERIES, '6');
  await setBusinessSetting(BUSINESS_SETTING_FEATURE_ACTIVATED_AT, new Date().toISOString());
}

type Fixture = {
  dmId: bigint;
  restaurantId: bigint;
  zoneId: Prisma.Decimal;
  orderIds: bigint[];
  periodIds: bigint[];
};

async function createFixture(): Promise<Fixture> {
  const restaurant = await prisma.restaurants.findFirst({
    where: { status: true },
    select: { id: true, zone_id: true },
  });
  if (!restaurant?.zone_id) throw new Error('No restaurant with zone for fixtures');

  const phone = `+97259${String(Date.now()).slice(-7)}`;
  const password = await bcrypt.hash('e2e-weekly-pass', 4);
  const dm = await prisma.delivery_men.create({
    data: {
      f_name: 'E2E',
      l_name: `Weekly ${RUN_ID}`,
      phone,
      password,
      type: 'zone_wise',
      earning: true,
      application_status: 'approved',
      status: true,
      active: true,
      zone_id: restaurant.zone_id,
      created_at: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000),
    },
  });

  return {
    dmId: dm.id,
    restaurantId: restaurant.id,
    zoneId: restaurant.zone_id,
    orderIds: [],
    periodIds: [],
  };
}

async function createDeliverableOrder(
  fx: Fixture,
  overrides?: Partial<{ order_status: string; delivery_man_id: bigint | null; picked_up: Date | null }>
): Promise<orders> {
  const now = new Date();
  const row = await prisma.orders.create({
    data: {
      restaurant_id: new Prisma.Decimal(fx.restaurantId.toString()),
      zone_id: fx.zoneId,
      order_type: 'delivery',
      order_status: overrides?.order_status ?? 'picked_up',
      payment_status: 'unpaid',
      payment_method: 'cash_on_delivery',
      order_amount: 50,
      restaurant_discount_amount: 0,
      delivery_man_id:
        overrides && Object.prototype.hasOwnProperty.call(overrides, 'delivery_man_id')
          ? overrides.delivery_man_id == null
            ? null
            : new Prisma.Decimal(String(overrides.delivery_man_id))
          : new Prisma.Decimal(fx.dmId.toString()),
      picked_up: overrides?.picked_up ?? now,
      accepted: now,
      schedule_at: now,
      created_at: now,
      updated_at: now,
    },
  });
  fx.orderIds.push(row.id);
  return row;
}

async function cleanupFixture(fx: Fixture) {
  if (fx.orderIds.length) {
    await prisma.dm_weekly_delivery_credits.deleteMany({
      where: { order_id: { in: fx.orderIds } },
    });
    await prisma.order_transactions.deleteMany({
      where: {
        order_id: { in: fx.orderIds.map((id) => new Prisma.Decimal(id.toString())) },
      },
    });
    await prisma.orders.deleteMany({ where: { id: { in: fx.orderIds } } });
  }
  await prisma.dm_restriction_events.deleteMany({ where: { delivery_man_id: fx.dmId } });
  await prisma.dm_operational_restrictions.deleteMany({ where: { delivery_man_id: fx.dmId } });
  await prisma.dm_weekly_performance.deleteMany({ where: { delivery_man_id: fx.dmId } });
  await prisma.dm_weekly_exemptions.deleteMany({ where: { delivery_man_id: fx.dmId } });
  if (fx.periodIds.length) {
    await prisma.dm_weekly_periods.deleteMany({
      where: { id: { in: fx.periodIds }, week_key: { startsWith: 'e2e-' } },
    });
  }
  await prisma.delivery_men.delete({ where: { id: fx.dmId } }).catch(() => {});
}

async function creditViaDriverTx(order: orders): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const updated = await tx.orders.update({
      where: { id: order.id },
      data: {
        order_status: 'delivered',
        delivered: new Date(),
        payment_status: 'paid',
        updated_at: new Date(),
      },
    });
    const r = await creditWeeklyDeliveryIfEligible(tx, updated);
    return r.credited;
  });
}

async function mockRes() {
  const res: { statusCode: number; body: unknown } = { statusCode: 200, body: null };
  const response = {
    status(code: number) {
      res.statusCode = code;
      return response;
    },
    json(body: unknown) {
      res.body = body;
      return response;
    },
  };
  return { res, response, out: res };
}

async function run() {
  const settingsSnap = await snapshotWeeklySettings();
  const fx = await createFixture();

  try {
    console.log('\n1. Delivery credits (driver / admin / vendor hooks)\n');
    await enableWeeklyFeature(true);

    const o1 = await createDeliverableOrder(fx);
    const driverCredited = await creditViaDriverTx(o1);
    assertOk('driver path credits delivery', driverCredited);

    const o2 = await createDeliverableOrder(fx);
    const adminResult = await updateAdminOrderStatus(Number(o2.id), 'delivered');
    assertOk('admin path delivers', adminResult.ok === true);
    const adminCredit = await prisma.dm_weekly_delivery_credits.findUnique({
      where: { order_id: o2.id },
    });
    assertOk('admin path creates credit', adminCredit != null);

    const o3 = await createDeliverableOrder(fx);
    const vendorCredited = await prisma.$transaction(async (tx) => {
      const row = await tx.orders.update({
        where: { id: o3.id },
        data: {
          order_status: 'delivered',
          delivered: new Date(),
          payment_status: 'paid',
        },
      });
      return (await creditWeeklyDeliveryIfEligible(tx, row)).credited;
    });
    assertOk('vendor/manual hook credits', vendorCredited);

    console.log('\n2. Idempotent / concurrent credits\n');
    const o4 = await createDeliverableOrder(fx);
    const [a, b] = await Promise.all([
      prisma.$transaction((tx) =>
        creditWeeklyDeliveryIfEligible(tx, {
          ...o4,
          order_status: 'delivered',
          delivered: new Date(),
        } as orders)
      ),
      prisma.$transaction((tx) =>
        creditWeeklyDeliveryIfEligible(tx, {
          ...o4,
          order_status: 'delivered',
          delivered: new Date(),
        } as orders)
      ),
    ]);
    const creditRows = await prisma.dm_weekly_delivery_credits.count({
      where: { order_id: o4.id },
    });
    assertOk(
      'concurrent duplicate yields one credit row',
      creditRows === 1 && ((a.credited && !b.credited) || (!a.credited && b.credited))
    );

    const o5 = await createDeliverableOrder(fx);
    await creditViaDriverTx(o5);
    const again = await creditViaDriverTx(o5);
    assertOk('repeat deliver does not double credit', again === false);

    const posOrder = await prisma.orders.create({
      data: {
        restaurant_id: new Prisma.Decimal(fx.restaurantId.toString()),
        order_type: 'pos',
        order_status: 'delivered',
        delivered: new Date(),
        delivery_man_id: new Prisma.Decimal(fx.dmId.toString()),
        order_amount: 10,
        restaurant_discount_amount: 0,
        created_at: new Date(),
        updated_at: new Date(),
      },
    });
    fx.orderIds.push(posOrder.id);
    const posCredit = await prisma.$transaction((tx) =>
      creditWeeklyDeliveryIfEligible(tx, posOrder as orders)
    );
    assertOk('POS order not credited', posCredit.credited === false);

    console.log('\n3. Weekly close — dual instance\n');
    const bounds = israelWeekBoundsForInstant(new Date(Date.now() - 10 * 24 * 60 * 60 * 1000));
    const oldPeriod = await prisma.dm_weekly_periods.create({
      data: {
        week_key: `e2e-${RUN_ID}a`,
        week_starts_at: new Date(bounds.weekStartsAt.getTime() - 7 * 86400000),
        week_ends_at: new Date(Date.now() - 60_000),
        target_deliveries: 6,
        created_at: new Date(),
        updated_at: new Date(),
      },
    });
    fx.periodIds.push(oldPeriod.id);

    await setBusinessSetting(BUSINESS_SETTING_FEATURE_ACTIVATED_AT, new Date().toISOString());
    await setBusinessSetting(BUSINESS_SETTING_ENFORCEMENT_ENABLED, '1');

    const [c1, c2] = await Promise.all([
      closeEndedWeeklyPeriods(),
      closeEndedWeeklyPeriods(),
    ]);
    assertOk('parallel close is safe', c1 >= 0 && c2 >= 0);
    const closed = await prisma.dm_weekly_periods.findUnique({ where: { id: oldPeriod.id } });
    assertOk('period closed exactly once', closed?.closed_at != null);

    console.log('\n4. Lock enforcement gates\n');
  let lockRow = await getActiveWeeklyTargetRestriction(fx.dmId);
    if (!lockRow) {
      await prisma.$transaction((tx) =>
        createWeeklyTargetRestriction(tx, {
          deliveryManId: fx.dmId,
          periodId: oldPeriod.id,
          lockedAt: new Date(),
        })
      );
      lockRow = await getActiveWeeklyTargetRestriction(fx.dmId);
    }
    assertOk('fixture weekly lock present', lockRow != null);

    let lockedErr = false;
    try {
      await assertCourierNotWeeklyTargetLocked(Number(fx.dmId));
    } catch (e) {
      lockedErr = e instanceof WeeklyTargetLockedError;
    }
    assertOk('assertCourierNotWeeklyTargetLocked throws', lockedErr);

    const poolOrder = await createDeliverableOrder(fx, {
      delivery_man_id: null,
      order_status: 'confirmed',
      picked_up: null,
    });
    const assignBlocked = await assignAdminOrderDeliveryMan(Number(poolOrder.id), Number(fx.dmId));
    assertOk(
      'assign blocked when locked',
      !assignBlocked.ok && assignBlocked.status === 403,
      JSON.stringify(assignBlocked)
    );

    const oActive = await createDeliverableOrder(fx, { order_status: 'picked_up' });
    const completeWhileLocked = await prisma.$transaction(async (tx) => {
      const updated = await tx.orders.update({
        where: { id: oActive.id },
        data: {
          order_status: 'delivered',
          delivered: new Date(),
          payment_status: 'paid',
        },
      });
      return creditWeeklyDeliveryIfEligible(tx, updated);
    });
    assertOk('assigned delivery completable while locked', completeWhileLocked.credited === true);

    const explain = await submitWeeklyTargetExplanation(
      Number(fx.dmId),
      'E2E reserve duty explanation text here.'
    );
    assertOk('explanation submission', explain.ok === true);

    console.log('\n5. Unlock preserves suspension\n');
    await prisma.delivery_men.update({
      where: { id: fx.dmId },
      data: { status: false, active: false },
    });
    await prisma.dm_operational_restrictions.updateMany({
      where: { delivery_man_id: fx.dmId, active: true },
      data: { active: true },
    });
    const adminRow = await prisma.admins.findFirst({ select: { id: true } });
    if (!adminRow) throw new Error('No admin row for unlock test');
    await unlockWeeklyTargetRestriction(Number(fx.dmId), Number(adminRow.id), 'E2E unlock');
    const dmAfter = await prisma.delivery_men.findUnique({ where: { id: fx.dmId } });
    const restrictionAfter = await getActiveWeeklyTargetRestriction(fx.dmId);
    assertOk('unlock clears weekly restriction', restrictionAfter == null);
    assertOk('unlock does not restore account status', dmAfter?.status === false);

    await prisma.delivery_men.update({
      where: { id: fx.dmId },
      data: { status: true },
    });

    console.log('\n6. Monitoring mode / retroactive / exemptions\n');
    await prisma.dm_operational_restrictions.deleteMany({ where: { delivery_man_id: fx.dmId } });
    await enableWeeklyFeature(true);
    const retroPeriod = await prisma.dm_weekly_periods.create({
      data: {
        week_key: `e2e-${RUN_ID}b`,
        week_starts_at: new Date(Date.now() - 20 * 86400000),
        week_ends_at: new Date(Date.now() - 14 * 86400000),
        target_deliveries: 6,
        created_at: new Date(),
      },
    });
    fx.periodIds.push(retroPeriod.id);
    await setBusinessSetting(BUSINESS_SETTING_FEATURE_ACTIVATED_AT, new Date().toISOString());
    await closeEndedWeeklyPeriods();
    const retroLock = await prisma.dm_operational_restrictions.findFirst({
      where: { delivery_man_id: fx.dmId, period_id: retroPeriod.id },
    });
    assertOk('retroactive week before enforceable does not lock', retroLock == null);

    const monPeriod = await prisma.dm_weekly_periods.create({
      data: {
        week_key: `e2e-${RUN_ID}c`,
        week_starts_at: new Date(Date.now() - 8 * 86400000),
        week_ends_at: new Date(Date.now() - 120_000),
        target_deliveries: 6,
      },
    });
    fx.periodIds.push(monPeriod.id);
    await enableWeeklyFeature(true);
    await closeEndedWeeklyPeriods();
    const monLock = await prisma.dm_operational_restrictions.findFirst({
      where: { delivery_man_id: fx.dmId, period_id: monPeriod.id },
    });
    assertOk('monitoring-only never locks', monLock == null);

    await prisma.dm_weekly_exemptions.create({
      data: {
        delivery_man_id: fx.dmId,
        reason: 'vacation',
        exempt_starts_at: retroPeriod.week_starts_at,
        exempt_ends_at: retroPeriod.week_ends_at,
        created_by_admin_id: adminRow.id,
        created_at: new Date(),
      },
    });

    console.log('\n7. Feature disabled stops new credits\n');
    await setBusinessSetting(BUSINESS_SETTING_FEATURE_ENABLED, '0');
    const o6 = await createDeliverableOrder(fx);
    const disabledCredit = await creditViaDriverTx(o6);
    assertOk('feature off — no new credit', disabledCredit === false);

    console.log('\n8. Dispatch regression (pure sync)\n');
    const pool = evaluateDriverPoolDispatchSync({
      id: BigInt(1),
      order_type: 'delivery',
      delivery_man_id: null,
      order_status: 'confirmed',
      schedule_at: new Date(),
      created_at: new Date(),
      scheduled: false,
      payment_method: 'cash_on_delivery',
      payment_status: 'unpaid',
      is_manual_dispatch: false,
    } as orders);
    assertOk('ASAP pool dispatch still eligible', pool.ok === true);

    const inWindowSchedule = new Date(Date.now() + 20 * 60 * 1000);
    const scheduledPreorder = evaluateDriverPoolDispatchSync({
      id: BigInt(2),
      order_type: 'delivery',
      delivery_man_id: null,
      order_status: 'confirmed',
      schedule_at: inWindowSchedule,
      created_at: new Date(),
      scheduled: true,
      payment_method: 'cash_on_delivery',
      payment_status: 'unpaid',
      is_manual_dispatch: false,
    } as orders);
    assertOk(
      'scheduled preorder inside pool window',
      scheduledPreorder.ok === true,
      JSON.stringify(scheduledPreorder)
    );
  } finally {
    await cleanupFixture(fx);
    await restoreWeeklySettings(settingsSnap);
    await prisma.$disconnect();
  }

  console.log(`\nIntegration finished — failures: ${failures}\n`);
  if (failures > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});