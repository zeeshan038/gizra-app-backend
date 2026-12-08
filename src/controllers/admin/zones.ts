import { Request, Response } from 'express';
import prisma from '../../config/database';
import {
  adminAssignRestaurantZoneSchema,
  adminCreateZoneSchema,
  adminUpdateZoneSchema,
} from '../../schemas/admin/Zone';
import {
  formattedCoordinatesFromGeoJson,
  getZoneWithGeoById,
  insertZone,
  updateZonePolygon,
  zoneExists,
} from '../../utils/zone/db';
import { listAdminZonesWithCounts } from '../../utils/admin/zones/listZonesAdmin';
import { invalidateAllDeliveryDistanceCache } from '../../utils/delivery/deliveryDistanceKm';
import {
  normalizeRoadDistanceMultiplier,
  normalizeZoneDeliveryDistanceMethod,
} from '../../utils/delivery/zoneDeliveryDistanceConfig';
import { LngLatPair } from '../../utils/zone/geometry';

function mapZoneAdmin(row: Awaited<ReturnType<typeof getZoneWithGeoById>>) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    display_name: row.display_name,
    status: row.status,
    per_km_shipping_charge: row.per_km_shipping_charge,
    minimum_shipping_charge: row.minimum_shipping_charge,
    base_distance_km: row.base_distance_km,
    maximum_shipping_charge: row.maximum_shipping_charge,
    max_cod_order_amount: row.max_cod_order_amount,
    increased_delivery_fee: row.increased_delivery_fee,
    increased_delivery_fee_status: row.increased_delivery_fee_status,
    increase_delivery_charge_message: row.increase_delivery_charge_message,
    delivery_distance_calculation_method:
      row.delivery_distance_calculation_method === 'haversine_road_multiplier'
        ? 'haversine_road_multiplier'
        : 'google_driving',
    road_distance_multiplier: normalizeRoadDistanceMultiplier(row.road_distance_multiplier),
    restaurant_wise_topic: row.restaurant_wise_topic,
    customer_wise_topic: row.customer_wise_topic,
    deliveryman_wise_topic: row.deliveryman_wise_topic,
    formated_coordinates: formattedCoordinatesFromGeoJson(row.geojson),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * @Description List all zones (PostGIS coordinates as formated_coordinates)
 * @Route GET /api/admin/zones/list
 */
export const listAdminZones = async (req: Request, res: Response): Promise<any> => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const zones = await listAdminZonesWithCounts(search);
    return res.status(200).json({
      status: true,
      msg: 'Success',
      data: { zones, total: zones.length },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Get one zone by id
 * @Route GET /api/admin/zones/detail/:id
 */
export const getAdminZone = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ status: false, msg: 'Invalid zone id' });
  }
  try {
    const row = await getZoneWithGeoById(id);
    if (!row) {
      return res.status(404).json({ status: false, msg: 'Zone not found' });
    }
    return res.status(200).json({ status: true, msg: 'Success', data: mapZoneAdmin(row) });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Create zone — polygon as [[lng, lat], ...] (Postman-friendly)
 * @Route POST /api/admin/zones/create
 */
export const createAdminZone = async (req: Request, res: Response): Promise<any> => {
  const validated = adminCreateZoneSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }

  const body = validated.value as {
    name: string;
    display_name?: string | null;
    status?: boolean;
    coordinates: LngLatPair[];
    per_km_shipping_charge?: number;
    minimum_shipping_charge?: number;
    base_distance_km?: number;
    maximum_shipping_charge?: number | null;
    max_cod_order_amount?: number | null;
    increased_delivery_fee?: number;
    increased_delivery_fee_status?: boolean;
    increase_delivery_charge_message?: string | null;
    delivery_distance_calculation_method?: 'google_driving' | 'haversine_road_multiplier' | null;
    road_distance_multiplier?: number;
  };

  try {
    const id = await insertZone({
      name: body.name,
      display_name: body.display_name?.trim() ? body.display_name : body.name,
      status: body.status ?? true,
      coordinates: body.coordinates,
      per_km_shipping_charge: body.per_km_shipping_charge ?? 0,
      minimum_shipping_charge: body.minimum_shipping_charge ?? 5,
      base_distance_km: body.base_distance_km ?? 2,
      maximum_shipping_charge: body.maximum_shipping_charge ?? null,
      max_cod_order_amount: body.max_cod_order_amount ?? null,
      increased_delivery_fee: body.increased_delivery_fee ?? 0,
      increased_delivery_fee_status: body.increased_delivery_fee_status ?? false,
      increase_delivery_charge_message: body.increase_delivery_charge_message ?? null,
    });

    if (
      body.delivery_distance_calculation_method != null ||
      body.road_distance_multiplier !== undefined
    ) {
      await prisma.zones.update({
        where: { id: BigInt(id) },
        data: {
          ...(body.delivery_distance_calculation_method != null
            ? {
                delivery_distance_calculation_method:
                  body.delivery_distance_calculation_method === 'haversine_road_multiplier'
                    ? 'haversine_road_multiplier'
                    : null,
              }
            : {}),
          ...(body.road_distance_multiplier !== undefined
            ? { road_distance_multiplier: body.road_distance_multiplier }
            : {}),
        },
      });
    }

    const row = await getZoneWithGeoById(id);
    return res.status(201).json({
      status: true,
      msg: 'Zone created successfully',
      data: mapZoneAdmin(row),
    });
  } catch (e: any) {
    return res.status(400).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Update zone metadata and/or polygon
 * @Route PUT /api/admin/zones/update/:id
 */
export const updateAdminZone = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) {
    return res.status(400).json({ status: false, msg: 'Invalid zone id' });
  }

  const validated = adminUpdateZoneSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }

  const body = validated.value as {
    name?: string;
    display_name?: string | null;
    status?: boolean;
    coordinates?: LngLatPair[];
    per_km_shipping_charge?: number;
    minimum_shipping_charge?: number;
    base_distance_km?: number;
    maximum_shipping_charge?: number | null;
    max_cod_order_amount?: number | null;
    increased_delivery_fee?: number;
    increased_delivery_fee_status?: boolean;
    increase_delivery_charge_message?: string | null;
    delivery_distance_calculation_method?: 'google_driving' | 'haversine_road_multiplier' | null;
    road_distance_multiplier?: number;
  };

  try {
    const existing = await prisma.zones.findUnique({
      where: { id: BigInt(id) },
      select: {
        id: true,
        delivery_distance_calculation_method: true,
        road_distance_multiplier: true,
      },
    });
    if (!existing) {
      return res.status(404).json({ status: false, msg: 'Zone not found' });
    }

    if (body.coordinates?.length) {
      await updateZonePolygon(id, body.coordinates);
    }

    const prevMethod = normalizeZoneDeliveryDistanceMethod(
      existing.delivery_distance_calculation_method
    );
    const prevMultiplier = normalizeRoadDistanceMultiplier(existing.road_distance_multiplier);

    await prisma.zones.update({
      where: { id: BigInt(id) },
      data: {
        ...(body.name != null ? { name: body.name } : {}),
        ...(body.display_name !== undefined ? { display_name: body.display_name } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.per_km_shipping_charge !== undefined
          ? { per_km_shipping_charge: body.per_km_shipping_charge }
          : {}),
        ...(body.minimum_shipping_charge !== undefined
          ? { minimum_shipping_charge: body.minimum_shipping_charge }
          : {}),
        ...(body.base_distance_km !== undefined
          ? { base_distance_km: body.base_distance_km }
          : {}),
        ...(body.maximum_shipping_charge !== undefined
          ? { maximum_shipping_charge: body.maximum_shipping_charge }
          : {}),
        ...(body.max_cod_order_amount !== undefined
          ? { max_cod_order_amount: body.max_cod_order_amount }
          : {}),
        ...(body.increased_delivery_fee !== undefined
          ? { increased_delivery_fee: body.increased_delivery_fee }
          : {}),
        ...(body.increased_delivery_fee_status !== undefined
          ? { increased_delivery_fee_status: body.increased_delivery_fee_status }
          : {}),
        ...(body.increase_delivery_charge_message !== undefined
          ? { increase_delivery_charge_message: body.increase_delivery_charge_message }
          : {}),
        ...(body.delivery_distance_calculation_method !== undefined
          ? {
              delivery_distance_calculation_method:
                body.delivery_distance_calculation_method === 'haversine_road_multiplier'
                  ? 'haversine_road_multiplier'
                  : null,
            }
          : {}),
        ...(body.road_distance_multiplier !== undefined
          ? { road_distance_multiplier: body.road_distance_multiplier }
          : {}),
        updated_at: new Date(),
      },
    });

    const nextMethod =
      body.delivery_distance_calculation_method !== undefined
        ? normalizeZoneDeliveryDistanceMethod(body.delivery_distance_calculation_method)
        : prevMethod;
    const nextMultiplier =
      body.road_distance_multiplier !== undefined
        ? normalizeRoadDistanceMultiplier(body.road_distance_multiplier)
        : prevMultiplier;
    if (nextMethod !== prevMethod || nextMultiplier !== prevMultiplier) {
      await invalidateAllDeliveryDistanceCache();
    }

    const row = await getZoneWithGeoById(id);
    return res.status(200).json({
      status: true,
      msg: 'Zone updated successfully',
      data: mapZoneAdmin(row),
    });
  } catch (e: any) {
    return res.status(400).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Assign a restaurant to a zone
 * @Route PUT /api/admin/zones/restaurant/:restaurantId
 */
export const assignRestaurantZone = async (req: Request, res: Response): Promise<any> => {
  const restaurantId = Number(req.params.restaurantId);
  if (!Number.isFinite(restaurantId)) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }

  const validated = adminAssignRestaurantZoneSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }

  const { zone_id } = validated.value as { zone_id: number };

  try {
    if (!(await zoneExists(zone_id))) {
      return res.status(404).json({ status: false, msg: 'Zone not found' });
    }

    const restaurant = await prisma.restaurants.findUnique({
      where: { id: BigInt(restaurantId) },
      select: { id: true },
    });
    if (!restaurant) {
      return res.status(404).json({ status: false, msg: 'Restaurant not found' });
    }

    const updated = await prisma.restaurants.update({
      where: { id: BigInt(restaurantId) },
      data: { zone_id, updated_at: new Date() },
      select: { id: true, name: true, zone_id: true },
    });

    return res.status(200).json({
      status: true,
      msg: 'Restaurant zone updated',
      data: {
        id: updated.id.toString(),
        name: updated.name,
        zone_id: updated.zone_id != null ? Number(updated.zone_id) : null,
      },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};
