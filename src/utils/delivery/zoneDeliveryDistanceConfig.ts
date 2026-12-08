import prisma from '../../config/database';

export type ZoneDeliveryDistanceMethod = 'google_driving' | 'haversine_road_multiplier';

export const DEFAULT_ROAD_DISTANCE_MULTIPLIER = 1.25;

export type ZoneDeliveryDistanceConfig = {
  method: ZoneDeliveryDistanceMethod;
  road_distance_multiplier: number;
};

export const ZONE_DELIVERY_DISTANCE_METHOD_VALUES: ZoneDeliveryDistanceMethod[] = [
  'google_driving',
  'haversine_road_multiplier',
];

export function normalizeZoneDeliveryDistanceMethod(
  raw: string | null | undefined
): ZoneDeliveryDistanceMethod {
  return raw === 'haversine_road_multiplier' ? 'haversine_road_multiplier' : 'google_driving';
}

export function normalizeRoadDistanceMultiplier(raw: number | null | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return DEFAULT_ROAD_DISTANCE_MULTIPLIER;
}

export function buildZoneDeliveryDistanceConfig(
  methodRaw: string | null | undefined,
  multiplierRaw: number | null | undefined
): ZoneDeliveryDistanceConfig {
  return {
    method: normalizeZoneDeliveryDistanceMethod(methodRaw),
    road_distance_multiplier: normalizeRoadDistanceMultiplier(multiplierRaw),
  };
}

export async function getZoneDeliveryDistanceConfig(
  zoneId: number | null | undefined
): Promise<ZoneDeliveryDistanceConfig> {
  if (zoneId == null || !Number.isFinite(zoneId)) {
    return buildZoneDeliveryDistanceConfig(null, null);
  }

  const zone = await prisma.zones.findUnique({
    where: { id: BigInt(zoneId) },
    select: {
      delivery_distance_calculation_method: true,
      road_distance_multiplier: true,
    },
  });

  if (!zone) {
    return buildZoneDeliveryDistanceConfig(null, null);
  }

  return buildZoneDeliveryDistanceConfig(
    zone.delivery_distance_calculation_method,
    zone.road_distance_multiplier
  );
}