import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcrypt';
import { Prisma } from '@prisma/client';
import prisma from '../../src/config/database';
import { WHATSAPP_E2E_ALLOWLIST_E164 } from './whatsapp-e2e-mocks';
import { normalizePhoneE164 } from '../../src/utils/whatsapp/phone';
import { timeToDate } from '../../src/utils/vendor/restaurantSetup/helpers';

export const E2E_TAG_PREFIX = 'wa_e2e_';

export type WhatsappE2eManifest = {
  runId: string;
  createdAt: string;
  customerUserId: number;
  vendorId: number;
  restaurantId: number;
  driverId: number;
  foodId: number;
  addressId: number;
  superAdminNotifySnapshot: unknown;
  fixturePhones: string[];
  vendorEmail: string;
  vendorPassword: string;
  customerEmail: string;
  /** False when reusing an existing users row with the allowlisted phone. */
  customerCreated?: boolean;
};

export function newRunId(): string {
  return crypto.randomBytes(4).toString('hex');
}

export function manifestPath(runId: string): string {
  const dir = path.join(__dirname, '..', '.whatsapp-e2e-runs');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${runId}.json`);
}

export function writeManifest(manifest: WhatsappE2eManifest): void {
  fs.writeFileSync(manifestPath(manifest.runId), JSON.stringify(manifest, null, 2), 'utf8');
}

export function readManifest(runId: string): WhatsappE2eManifest {
  const raw = fs.readFileSync(manifestPath(runId), 'utf8');
  return JSON.parse(raw) as WhatsappE2eManifest;
}

function uniquePhone(runId: string, slot: number): string {
  return `+9230126${String(slot).padStart(2, '0')}${runId.slice(0, 4)}`;
}

async function findUserByAllowlistedPhone(): Promise<{ id: bigint; email: string | null } | null> {
  const target = normalizePhoneE164(WHATSAPP_E2E_ALLOWLIST_E164) ?? WHATSAPP_E2E_ALLOWLIST_E164;
  const candidates = await prisma.users.findMany({
    where: {
      OR: [
        { phone: target },
        { phone: WHATSAPP_E2E_ALLOWLIST_E164 },
        { phone: WHATSAPP_E2E_ALLOWLIST_E164.replace(/^\+/, '') },
      ],
    },
    select: { id: true, email: true, phone: true },
    take: 5,
  });
  for (const row of candidates) {
    const norm = normalizePhoneE164(row.phone ?? '');
    if (norm === target) return { id: row.id, email: row.email };
  }
  return null;
}

async function seedOpenAllWeekSchedule(restaurantId: number): Promise<void> {
  const now = new Date();
  await prisma.restaurant_schedule.createMany({
    data: Array.from({ length: 7 }, (_, day) => ({
      restaurant_id: restaurantId,
      day: BigInt(day),
      opening_time: timeToDate('00:00'),
      closing_time: timeToDate('23:59'),
      created_at: now,
      updated_at: now,
    })),
  });
}

export async function snapshotSuperAdminNotify(): Promise<unknown> {
  const row = await prisma.whatsapp_super_admin_order_notify.findUnique({ where: { id: 1 } });
  return row
    ? {
        enabled: row.enabled,
        recipients_json: row.recipients_json,
        driver_whatsapp_notifications_enabled: row.driver_whatsapp_notifications_enabled,
        driver_whatsapp_notifications_started_at: row.driver_whatsapp_notifications_started_at,
      }
    : null;
}

export async function configureTestSuperAdminNotify(): Promise<void> {
  const now = new Date();
  const recipients = JSON.stringify([
    { phone: WHATSAPP_E2E_ALLOWLIST_E164, locale: 'en', enabled: true },
  ]);
  await prisma.whatsapp_super_admin_order_notify.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: true,
      recipients_json: recipients,
      driver_whatsapp_notifications_enabled: true,
      driver_whatsapp_notifications_started_at: new Date(now.getTime() - 60_000),
      updated_at: now,
    },
    update: {
      enabled: true,
      recipients_json: recipients,
      driver_whatsapp_notifications_enabled: true,
      driver_whatsapp_notifications_started_at: new Date(now.getTime() - 60_000),
      updated_at: now,
    },
  });
}

export async function restoreSuperAdminNotify(snapshot: unknown): Promise<void> {
  if (!snapshot || typeof snapshot !== 'object') return;
  const s = snapshot as Record<string, unknown>;
  await prisma.whatsapp_super_admin_order_notify.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      enabled: Boolean(s.enabled),
      recipients_json: String(s.recipients_json ?? '[]'),
      driver_whatsapp_notifications_enabled: Boolean(s.driver_whatsapp_notifications_enabled),
      driver_whatsapp_notifications_started_at:
        s.driver_whatsapp_notifications_started_at != null
          ? new Date(String(s.driver_whatsapp_notifications_started_at))
          : null,
      updated_at: new Date(),
    },
    update: {
      enabled: Boolean(s.enabled),
      recipients_json: String(s.recipients_json ?? '[]'),
      driver_whatsapp_notifications_enabled: Boolean(s.driver_whatsapp_notifications_enabled),
      driver_whatsapp_notifications_started_at:
        s.driver_whatsapp_notifications_started_at != null
          ? new Date(String(s.driver_whatsapp_notifications_started_at))
          : null,
      updated_at: new Date(),
    },
  });
}

export async function createWhatsappE2eFixtures(runId: string): Promise<WhatsappE2eManifest> {
  const tag = `${E2E_TAG_PREFIX}${runId}`;
  const now = new Date();
  const vendorEmail = `${tag}@vendor.gizra.test`;
  const customerEmail = `${tag}@customer.gizra.test`;
  const vendorPassword = `WaE2e!${runId}`;
  const hashed = await bcrypt.hash(vendorPassword, 10);

  const existingVendor = await prisma.vendors.findFirst({ where: { email: vendorEmail } });
  if (existingVendor) {
    throw new Error(`Fixture collision: vendor ${vendorEmail} already exists. Run cleanup first.`);
  }

  const zone = await prisma.zones.findFirst({
    where: { status: true },
    orderBy: { id: 'asc' },
  });
  if (!zone) {
    throw new Error('[whatsapp-e2e] No active zone in database — seed zones first');
  }

  const vendorPhone = uniquePhone(runId, 1);
  const restaurantPhone = uniquePhone(runId, 2);
  const driverPhone = uniquePhone(runId, 3);

  const fixturePhones = [
    WHATSAPP_E2E_ALLOWLIST_E164,
    vendorPhone,
    restaurantPhone,
    driverPhone,
  ];
  process.env.WHATSAPP_E2E_FIXTURE_PHONES = fixturePhones.join(',');

  const superAdminNotifySnapshot = await snapshotSuperAdminNotify();
  await configureTestSuperAdminNotify();

  const vendor = await prisma.vendors.create({
    data: {
      f_name: 'WA',
      l_name: `E2E ${runId}`,
      phone: vendorPhone,
      email: vendorEmail,
      password: hashed,
      status: true,
      created_at: now,
      updated_at: now,
    },
  });

  const restaurant = await prisma.restaurants.create({
    data: {
      name: `WA E2E ${runId}`,
      phone: restaurantPhone,
      email: vendorEmail,
      vendor_id: new Prisma.Decimal(vendor.id.toString()),
      zone_id: new Prisma.Decimal(zone.id.toString()),
      latitude: '32.0853',
      longitude: '34.7818',
      address: 'WhatsApp E2E test restaurant',
      minimum_order: 0,
      status: true,
      active: true,
      delivery: true,
      take_away: true,
      restaurant_model: 'commission',
      created_at: now,
      updated_at: now,
    },
  });

  await prisma.restaurant_zone.create({
    data: {
      restaurant_id: new Prisma.Decimal(restaurant.id.toString()),
      zone_id: new Prisma.Decimal(zone.id.toString()),
      created_at: now,
      updated_at: now,
    },
  });

  await prisma.restaurant_configs.create({
    data: {
      restaurant_id: Number(restaurant.id),
      instant_order: true,
      customer_date_order_sratus: false,
      customer_order_date: 0,
      created_at: now,
      updated_at: now,
    },
  });
  await seedOpenAllWeekSchedule(Number(restaurant.id));

  await prisma.restaurant_whatsapp_order_notify.upsert({
    where: { restaurant_id: new Prisma.Decimal(restaurant.id.toString()) },
    create: {
      restaurant_id: new Prisma.Decimal(restaurant.id.toString()),
      enabled: true,
      phone_primary: WHATSAPP_E2E_ALLOWLIST_E164,
      locale_primary: 'en',
      phone_secondary: null,
      locale_secondary: 'en',
      updated_at: now,
    },
    update: {
      enabled: true,
      phone_primary: WHATSAPP_E2E_ALLOWLIST_E164,
      locale_primary: 'en',
      phone_secondary: null,
      updated_at: now,
    },
  });

  const food = await prisma.food.create({
    data: {
      name: `E2E Item ${runId}`,
      restaurant_id: Number(restaurant.id),
      price: 25,
      status: true,
      veg: true,
      created_at: now,
      updated_at: now,
    },
  });

  const existingCustomer = await findUserByAllowlistedPhone();
  let customerCreated = true;
  const customer = existingCustomer
    ? await prisma.users.findUniqueOrThrow({ where: { id: existingCustomer.id } })
    : await prisma.users.create({
        data: {
          f_name: 'WA',
          l_name: 'Tester',
          email: customerEmail,
          phone: WHATSAPP_E2E_ALLOWLIST_E164,
          password: hashed,
          status: true,
          created_at: now,
          updated_at: now,
        },
      });
  if (existingCustomer) {
    customerCreated = false;
    console.log(
      `[whatsapp-e2e] Reusing existing customer user id=${customer.id} phone=${WHATSAPP_E2E_ALLOWLIST_E164} (no duplicate users.phone row)`
    );
  }

  const address = await prisma.customer_addresses.create({
    data: {
      user_id: Number(customer.id),
      contact_person_name: 'WA Tester',
      contact_person_number: WHATSAPP_E2E_ALLOWLIST_E164,
      address_type: 'others',
      address: 'E2E St, Lahore',
      latitude: '31.5204',
      longitude: '74.3587',
      zone_id: Number(zone.id),
      created_at: now,
      updated_at: now,
    },
  });

  const driver = await prisma.delivery_men.create({
    data: {
      f_name: 'WA',
      l_name: `Driver ${runId}`,
      phone: driverPhone,
      email: `${tag}@driver.gizra.test`,
      password: hashed,
      zone_id: new Prisma.Decimal(zone.id.toString()),
      status: true,
      active: true,
      type: 'zone_wise',
      application_status: 'approved',
      whatsapp_order_notify_opt_in: true,
      whatsapp_locale: 'en',
      created_at: now,
      updated_at: now,
    },
  });

  await prisma.delivery_man_wallets.create({
    data: {
      delivery_man_id: new Prisma.Decimal(driver.id.toString()),
      created_at: now,
      updated_at: now,
    },
  });

  await prisma.restaurant_wallets.create({
    data: {
      vendor_id: new Prisma.Decimal(vendor.id.toString()),
      created_at: now,
      updated_at: now,
    },
  });

  const manifest: WhatsappE2eManifest = {
    runId,
    createdAt: now.toISOString(),
    customerUserId: Number(customer.id),
    vendorId: Number(vendor.id),
    restaurantId: Number(restaurant.id),
    driverId: Number(driver.id),
    foodId: Number(food.id),
    addressId: Number(address.id),
    superAdminNotifySnapshot,
    fixturePhones,
    vendorEmail,
    vendorPassword,
    customerEmail: customer.email ?? customerEmail,
    customerCreated,
  };
  writeManifest(manifest);
  return manifest;
}

export async function cleanupWhatsappE2eRun(runId: string): Promise<void> {
  const manifest = readManifest(runId);
  const orderIds = await prisma.orders.findMany({
    where: { restaurant_id: manifest.restaurantId },
    select: { id: true },
  });
  const oidList = orderIds.map((o) => new Prisma.Decimal(o.id.toString()));

  if (oidList.length) {
    await prisma.whatsapp_messages.deleteMany({
      where: { order_id: { in: oidList.map((d) => Number(d)) } },
    });
    for (const oid of orderIds) {
      await prisma.$executeRaw`
        DELETE FROM order_fulfillment_outbox WHERE order_id = CAST(${oid.id.toString()} AS numeric)
      `;
    }
    await prisma.order_details.deleteMany({ where: { order_id: { in: oidList } } });
    await prisma.orders.deleteMany({ where: { id: { in: orderIds.map((o) => o.id) } } });
  }

  await prisma.restaurant_whatsapp_order_notify.deleteMany({
    where: { restaurant_id: new Prisma.Decimal(manifest.restaurantId) },
  });
  await prisma.food.deleteMany({ where: { restaurant_id: manifest.restaurantId } });
  await prisma.restaurant_schedule.deleteMany({
    where: { restaurant_id: manifest.restaurantId },
  });
  await prisma.restaurant_configs.deleteMany({
    where: { restaurant_id: manifest.restaurantId },
  });
  await prisma.customer_addresses.deleteMany({ where: { id: BigInt(manifest.addressId) } });
  await prisma.delivery_man_wallets.deleteMany({
    where: { delivery_man_id: new Prisma.Decimal(manifest.driverId) },
  });
  await prisma.delivery_men.deleteMany({ where: { id: BigInt(manifest.driverId) } });
  await prisma.restaurant_wallets.deleteMany({
    where: { vendor_id: new Prisma.Decimal(manifest.vendorId) },
  });
  await prisma.restaurant_zone.deleteMany({
    where: { restaurant_id: new Prisma.Decimal(manifest.restaurantId) },
  });
  await prisma.restaurants.deleteMany({ where: { id: BigInt(manifest.restaurantId) } });
  await prisma.vendors.deleteMany({ where: { id: BigInt(manifest.vendorId) } });
  if (manifest.customerCreated !== false) {
    await prisma.users.deleteMany({
      where: {
        id: BigInt(manifest.customerUserId),
        email: { contains: `${E2E_TAG_PREFIX}${runId}` },
      },
    });
  }

  await restoreSuperAdminNotify(manifest.superAdminNotifySnapshot);

  try {
    fs.unlinkSync(manifestPath(runId));
  } catch {
    /* ignore */
  }
}