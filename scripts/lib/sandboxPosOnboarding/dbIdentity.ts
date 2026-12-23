import type { PrismaClient } from '@prisma/client';

export type PublicDevFingerprint = {
  apiBase: string;
  restaurantId: number;
  restaurantName: string;
  zoneId: number;
  zoneName: string;
  minimumShippingCharge: number;
  perKmShippingCharge: number;
  maximumShippingCharge: number;
  appMinimumVersionAndroid: string;
  digitalPayment: boolean;
  cashOnDelivery: boolean;
};

export type DatabaseFingerprint = {
  database: string;
  serverAddr: string | null;
  serverPort: number | null;
  restaurantId: number;
  restaurantName: string;
  zoneId: number | null;
  zoneName: string | null;
  minimumShippingCharge: number | null;
  perKmShippingCharge: number | null;
  maximumShippingCharge: number | null;
  appMinimumVersionAndroid: string | null;
  digitalPayment: string | null;
  cashOnDelivery: string | null;
};

const PROD_API_BASE = 'https://backend-prod.gizra.app';

function num(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function settingEnabled(raw: string | null | undefined): boolean {
  const v = (raw ?? '').toString().trim().toLowerCase();
  if (!v) return false;
  if (v === '1' || v === 'true') return true;
  try {
    const parsed = JSON.parse(v) as { status?: unknown };
    return parsed?.status === 1 || parsed?.status === '1' || parsed?.status === true;
  } catch {
    return false;
  }
}

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`Fingerprint fetch failed: HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

export async function fetchPublicApiFingerprint(
  apiBase: string,
  restaurantId: number,
  restaurantLat: string,
  restaurantLng: string
): Promise<PublicDevFingerprint> {
  const base = apiBase.replace(/\/$/, '');
  const [restaurantBody, zoneBody, configBody] = await Promise.all([
    fetchJson(`${base}/api/consumer/restaurants/${restaurantId}`),
    fetchJson(
      `${base}/api/consumer/config/zone-id?lat=${encodeURIComponent(restaurantLat)}&lng=${encodeURIComponent(restaurantLng)}`
    ),
    fetchJson(`${base}/api/consumer/config`),
  ]);

  const zone = Array.isArray(zoneBody.zone_data) ? zoneBody.zone_data[0] : null;
  if (!restaurantBody?.data?.name || !zone?.id) {
    throw new Error(`Incomplete public fingerprint from ${base}`);
  }

  return {
    apiBase: base,
    restaurantId: Number(restaurantBody.data.id),
    restaurantName: String(restaurantBody.data.name),
    zoneId: Number(zone.id),
    zoneName: String(zone.name ?? ''),
    minimumShippingCharge: Number(zone.minimum_shipping_charge),
    perKmShippingCharge: Number(zone.per_km_shipping_charge),
    maximumShippingCharge: Number(zone.maximum_shipping_charge),
    appMinimumVersionAndroid: String(configBody.app_minimum_version_android ?? ''),
    digitalPayment: Boolean(configBody.digital_payment),
    cashOnDelivery: Boolean(configBody.cash_on_delivery),
  };
}

export async function loadDatabaseFingerprint(
  prisma: PrismaClient,
  restaurantId: number
): Promise<DatabaseFingerprint> {
  const [session] = await prisma.$queryRaw<
    Array<{ db: string; server_addr: string | null; server_port: number | null }>
  >`
    SELECT current_database() AS db,
           inet_server_addr()::text AS server_addr,
           inet_server_port()::int AS server_port
  `;

  const restaurant = await prisma.restaurants.findUnique({
    where: { id: BigInt(restaurantId) },
    select: { id: true, name: true, zone_id: true },
  });
  if (!restaurant) {
    throw new Error(`Restaurant ${restaurantId} not found while fingerprinting database.`);
  }

  const zoneId = restaurant.zone_id != null ? Number(restaurant.zone_id) : null;
  const zone =
    zoneId != null
      ? await prisma.zones.findUnique({
          where: { id: BigInt(zoneId) },
          select: {
            id: true,
            name: true,
            minimum_shipping_charge: true,
            per_km_shipping_charge: true,
            maximum_shipping_charge: true,
          },
        })
      : null;

  const settings = await prisma.business_settings.findMany({
    where: {
      key: {
        in: ['app_minimum_version_android', 'digital_payment', 'cash_on_delivery'],
      },
    },
    select: { key: true, value: true },
  });
  const byKey = Object.fromEntries(settings.map((row) => [row.key, row.value]));

  return {
    database: session?.db ?? '',
    serverAddr: session?.server_addr ?? null,
    serverPort: session?.server_port ?? null,
    restaurantId: Number(restaurant.id),
    restaurantName: restaurant.name,
    zoneId,
    zoneName: zone?.name ?? null,
    minimumShippingCharge: num(zone?.minimum_shipping_charge),
    perKmShippingCharge: num(zone?.per_km_shipping_charge),
    maximumShippingCharge: num(zone?.maximum_shipping_charge),
    appMinimumVersionAndroid: byKey.app_minimum_version_android ?? null,
    digitalPayment: byKey.digital_payment ?? null,
    cashOnDelivery: byKey.cash_on_delivery ?? null,
  };
}

function fingerprintScore(db: DatabaseFingerprint, api: PublicDevFingerprint): number {
  let score = 0;
  if (db.restaurantName.trim() === api.restaurantName.trim()) score += 2;
  if (db.zoneId === api.zoneId) score += 2;
  if (db.minimumShippingCharge === api.minimumShippingCharge) score += 3;
  if (db.perKmShippingCharge === api.perKmShippingCharge) score += 3;
  if (db.maximumShippingCharge === api.maximumShippingCharge) score += 2;
  if ((db.appMinimumVersionAndroid ?? '') === api.appMinimumVersionAndroid) score += 4;
  if (settingEnabled(db.digitalPayment) === api.digitalPayment) score += 1;
  if (settingEnabled(db.cashOnDelivery) === api.cashOnDelivery) score += 1;
  return score;
}

export async function assertConnectedDatabaseIsBackendDev(input: {
  prisma: PrismaClient;
  apiBase: string;
  restaurantId: number;
  restaurantLat: string;
  restaurantLng: string;
}): Promise<{ db: DatabaseFingerprint; dev: PublicDevFingerprint; prod: PublicDevFingerprint }> {
  const [db, dev, prod] = await Promise.all([
    loadDatabaseFingerprint(input.prisma, input.restaurantId),
    fetchPublicApiFingerprint(
      input.apiBase,
      input.restaurantId,
      input.restaurantLat,
      input.restaurantLng
    ),
    fetchPublicApiFingerprint(
      PROD_API_BASE,
      input.restaurantId,
      input.restaurantLat,
      input.restaurantLng
    ),
  ]);

  if (db.database !== 'gizra_db') {
    throw new Error(`Connected database is "${db.database}", expected gizra_db.`);
  }

  const devScore = fingerprintScore(db, dev);
  const prodScore = fingerprintScore(db, prod);

  if (devScore < 12) {
    throw new Error(
      `Connected database does not match backend-dev fingerprint (devScore=${devScore}, prodScore=${prodScore}).`
    );
  }
  if (prodScore > devScore) {
    throw new Error(
      `Connected database matches production more closely than backend-dev (devScore=${devScore}, prodScore=${prodScore}). Refusing to continue.`
    );
  }
  if (
    db.minimumShippingCharge === prod.minimumShippingCharge &&
    db.perKmShippingCharge === prod.perKmShippingCharge &&
    db.appMinimumVersionAndroid === prod.appMinimumVersionAndroid &&
    (prod.minimumShippingCharge !== dev.minimumShippingCharge ||
      prod.appMinimumVersionAndroid !== dev.appMinimumVersionAndroid)
  ) {
    throw new Error(
      'Connected database zone/app fingerprint matches production, not backend-dev. Refusing to continue.'
    );
  }

  return { db, dev, prod };
}
