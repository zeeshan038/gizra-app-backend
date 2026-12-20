/**
 * Verifies admin manual assign works for offline (active=false) drivers on regular + scheduled orders.
 * Pool notify list still requires active=true.
 *
 * Run: npx ts-node scripts/test-admin-assign-offline-driver.ts
 */
import dotenv from 'dotenv';
import path from 'path';
import prisma from '../src/config/database';
import {
  assignAdminOrderDeliveryMan,
  listNotifiedDeliveryMenForZone,
} from '../src/utils/admin/orders/assignDeliveryMan';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const TAG = `e2e-admin-assign-${Date.now().toString().slice(-6)}`;

async function main() {
  const restaurant = await prisma.restaurants.findFirst({
    where: { status: true, zone_id: { not: null } },
    select: { id: true, zone_id: true, vendor_id: true },
  });
  if (!restaurant?.zone_id) {
    throw new Error('No restaurant with zone_id for fixtures');
  }
  const zoneId = Number(restaurant.zone_id);

  const offlineDm = await prisma.delivery_men.findFirst({
    where: {
      type: 'zone_wise',
      application_status: 'approved',
      status: true,
      active: false,
      zone_id: restaurant.zone_id,
    },
    select: { id: true },
  });
  if (!offlineDm) {
    throw new Error('No offline approved driver in restaurant zone — need active=false fixture');
  }
  const dmId = Number(offlineDm.id);

  const onlineIds = new Set(
    (await listNotifiedDeliveryMenForZone(zoneId)).map((d) => d.id)
  );
  if (onlineIds.has(String(dmId))) {
    throw new Error('Offline driver must not appear in pool notify list');
  }
  console.log('OK pool notify list excludes offline driver');

  const now = new Date();
  const scheduledAt = new Date(now.getTime() + 48 * 60 * 60 * 1000);

  const baseOrder = {
    restaurant_id: Number(restaurant.id),
    zone_id: zoneId,
    order_status: 'confirmed' as const,
    order_type: 'delivery' as const,
    payment_method: 'digital_payment' as const,
    payment_status: 'paid' as const,
    order_amount: 50,
    delivery_charge: 10,
    restaurant_discount_amount: 0,
    delivery_man_id: null,
    created_at: now,
    updated_at: now,
  };

  const regular = await prisma.orders.create({
    data: {
      ...baseOrder,
      scheduled: false,
      schedule_at: now,
    },
  });

  const scheduled = await prisma.orders.create({
    data: {
      ...baseOrder,
      scheduled: true,
      schedule_at: scheduledAt,
    },
  });

  try {
    for (const label of ['regular', 'scheduled'] as const) {
      const order = label === 'regular' ? regular : scheduled;
      const orderId = Number(order.id);
      const result = await assignAdminOrderDeliveryMan(orderId, dmId);
      if (!result.ok) {
        throw new Error(`${label} assign failed: ${JSON.stringify(result)}`);
      }
      const row = await prisma.orders.findUnique({
        where: { id: order.id },
        select: { delivery_man_id: true, order_status: true, scheduled: true },
      });
      if (Number(row?.delivery_man_id) !== dmId) {
        throw new Error(`${label}: delivery_man_id not set`);
      }
      if (row?.order_status !== 'accepted') {
        throw new Error(`${label}: expected accepted, got ${row?.order_status}`);
      }
      console.log(`OK admin assign offline driver on ${label} order #${orderId}`);
      await prisma.orders.update({
        where: { id: order.id },
        data: { delivery_man_id: null, order_status: 'confirmed', updated_at: new Date() },
      });
    }

    const suspended = await prisma.delivery_men.findFirst({
      where: { application_status: 'approved', status: false },
      select: { id: true },
    });
    if (suspended) {
      const blocked = await assignAdminOrderDeliveryMan(Number(regular.id), Number(suspended.id));
      if (blocked.ok || blocked.status !== 404) {
        throw new Error('Suspended driver should return 404');
      }
      console.log('OK suspended driver still rejected');
    }

    console.log(`\nAll checks passed (${TAG})`);
  } finally {
    await prisma.orders.deleteMany({ where: { id: { in: [regular.id, scheduled.id] } } });
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());