import { distanceKm } from '../consumer/favouriteHelpers';
import { computeDrivingRouteDistanceMeters } from '../consumer/googlePlaces';
import { redisDeleteByPrefix, redisGet, redisSetEx } from '../redis/client';
import { DeliveryDistanceUnavailableError } from './deliveryDistanceError';
import {
  DEFAULT_ROAD_DISTANCE_MULTIPLIER,
  type ZoneDeliveryDistanceConfig,
  buildZoneDeliveryDistanceConfig,
} from './zoneDeliveryDistanceConfig';

export type DeliveryDistanceSource = 'google' | 'cache' | 'haversine';

export type ResolveDeliveryDistanceResult = {
  distance_km: number;
  source: DeliveryDistanceSource;
};

export type ResolveDeliveryDistanceDeps = {
  getCached?: (key: string) => Promise<number | null>;
  setCached?: (key: string, km: number, ttlSeconds: number) => Promise<void>;
  fetchDrivingMeters?: (params: {
    originLat: number;
    originLng: number;
    destinationLat: number;
    destinationLng: number;
  }) => Promise<number>;
};

/** 30 minutes — shared by quote and place-order for consistent fees. */
export const DELIVERY_DISTANCE_CACHE_TTL_SECONDS = 30 * 60;

const CACHE_KEY_PREFIX = 'delivery:drive_km:v2';

/** ~1.1 m precision; keeps quote/place keys aligned for the same pin. */
export function roundCoordForCache(value: number): string {
  return (Math.round(value * 1e5) / 1e5).toFixed(5);
}

function roundMultiplierForCache(value: number): string {
  return (Math.round(value * 1e4) / 1e4).toFixed(4);
}

export function deliveryDistanceCacheKey(params: {
  originLat: number;
  originLng: number;
  destinationLat: number;
  destinationLng: number;
  distanceConfig?: ZoneDeliveryDistanceConfig;
}): string {
  const config = params.distanceConfig ?? buildZoneDeliveryDistanceConfig(null, null);
  const segments = [
    CACHE_KEY_PREFIX,
    config.method,
    config.method === 'haversine_road_multiplier'
      ? roundMultiplierForCache(config.road_distance_multiplier)
      : 'google',
    roundCoordForCache(params.originLat),
    roundCoordForCache(params.originLng),
    roundCoordForCache(params.destinationLat),
    roundCoordForCache(params.destinationLng),
  ];
  return segments.join(':');
}

function metersToKm(meters: number): number {
  return Math.round((meters / 1000) * 1000) / 1000;
}

function straightLineToRoadKm(
  originLat: number,
  originLng: number,
  destinationLat: number,
  destinationLng: number,
  multiplier: number
): number {
  const straight = distanceKm(originLat, originLng, destinationLat, destinationLng);
  return Math.round(straight * multiplier * 1000) / 1000;
}

async function defaultGetCached(key: string): Promise<number | null> {
  const raw = await redisGet(key);
  if (raw == null) return null;
  const km = Number(raw);
  return Number.isFinite(km) && km >= 0 ? km : null;
}

async function defaultSetCached(key: string, km: number, ttlSeconds: number): Promise<void> {
  await redisSetEx(key, ttlSeconds, String(km));
}

/** Clear cached delivery distances after zone distance settings change. */
export async function invalidateAllDeliveryDistanceCache(): Promise<void> {
  await redisDeleteByPrefix(`${CACHE_KEY_PREFIX}:`);
}

/**
 * Authoritative delivery distance for billing/restrictions.
 * Default (unconfigured zone): Google Routes DRIVE + Redis cache.
 * Optional per zone: Haversine straight-line × road multiplier (no Google call).
 */
export async function resolveDeliveryDistanceKm(
  params: {
    originLat: number;
    originLng: number;
    destinationLat: number;
    destinationLng: number;
    distanceConfig?: ZoneDeliveryDistanceConfig;
  },
  deps?: ResolveDeliveryDistanceDeps
): Promise<ResolveDeliveryDistanceResult> {
  const { originLat, originLng, destinationLat, destinationLng } = params;
  const distanceConfig = params.distanceConfig ?? buildZoneDeliveryDistanceConfig(null, null);

  if (
    ![originLat, originLng, destinationLat, destinationLng].every(
      (n) => typeof n === 'number' && Number.isFinite(n)
    )
  ) {
    throw new DeliveryDistanceUnavailableError('Invalid coordinates for driving distance');
  }

  const getCached = deps?.getCached ?? defaultGetCached;
  const setCached = deps?.setCached ?? defaultSetCached;
  const fetchDrivingMeters = deps?.fetchDrivingMeters ?? computeDrivingRouteDistanceMeters;

  const cacheKey = deliveryDistanceCacheKey({ ...params, distanceConfig });

  try {
    const cachedKm = await getCached(cacheKey);
    if (cachedKm != null) {
      return {
        distance_km: Math.round(cachedKm * 1000) / 1000,
        source: 'cache',
      };
    }
  } catch (err) {
    console.warn(
      '[delivery-distance] cache read failed',
      err instanceof Error ? err.message : err
    );
  }

  if (distanceConfig.method === 'haversine_road_multiplier') {
    const mult =
      distanceConfig.road_distance_multiplier > 0
        ? distanceConfig.road_distance_multiplier
        : DEFAULT_ROAD_DISTANCE_MULTIPLIER;
    const distance_km = straightLineToRoadKm(
      originLat,
      originLng,
      destinationLat,
      destinationLng,
      mult
    );

    try {
      await setCached(cacheKey, distance_km, DELIVERY_DISTANCE_CACHE_TTL_SECONDS);
    } catch (err) {
      console.warn(
        '[delivery-distance] cache write failed',
        err instanceof Error ? err.message : err
      );
    }

    return { distance_km, source: 'haversine' };
  }

  let meters: number;
  try {
    meters = await fetchDrivingMeters({
      originLat,
      originLng,
      destinationLat,
      destinationLng,
    });
  } catch (err) {
    console.warn(
      '[delivery-distance] Google Routes failed',
      err instanceof Error ? err.message : err
    );
    throw new DeliveryDistanceUnavailableError();
  }

  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) {
    throw new DeliveryDistanceUnavailableError();
  }

  const distance_km = metersToKm(meters);

  try {
    await setCached(cacheKey, distance_km, DELIVERY_DISTANCE_CACHE_TTL_SECONDS);
  } catch (err) {
    console.warn(
      '[delivery-distance] cache write failed',
      err instanceof Error ? err.message : err
    );
  }

  return { distance_km, source: 'google' };
}