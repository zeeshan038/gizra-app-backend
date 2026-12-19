import { orders, Prisma } from '@prisma/client';
import prisma from '../../config/database';
import {
  parseDeliveryAddress,
  resolveOrderDeliveryAddress,
} from '../vendor/order/detailMapper';
import { publicMediaUrl } from '../mediaStorage';
import {
  resolveDriverOrderPartyImageUrl,
  resolveOrderListRestaurantLogoUrl,
} from '../order/orderListImages';
import { mapOrderCookingTimeForApi } from '../vendor/order/cookingTime';
import { driverOrderListCardIdentity } from '../order/orderIdentity';
import { isMarketplaceDeliveryPreorder } from '../order/marketplacePreorder';
import { getDefaultRestaurantTimeZone } from '../consumer/restaurantAvailability';
import type { OrderScheduleContract } from '../order/scheduleContract';
import { mapOrderScheduleContract } from '../order/scheduleContract';
import { resolveDriverFacingOrderNotes } from '../order/orderNoteDelivery';

export const DM_ACTIVE_ORDER_STATUSES = [
  'accepted',
  'confirmed',
  'pending',
  'processing',
  'picked_up',
  'handover',
] as const;

/** Assigned orders that count toward the driver concurrent cap (not delivered/canceled). */
export const DM_CONCURRENT_ORDER_STATUSES = [
  'accepted',
  'confirmed',
  'processing',
  'handover',
  'picked_up',
] as const;

export const DM_LATEST_BASE_STATUSES = ['confirmed', 'accepted', 'processing', 'handover'] as const;

/** Fallback when admin `dm_maximum_orders` is missing, empty, or invalid. */
export const DM_DEFAULT_MAX_CONCURRENT_ORDERS = 2;

export function resolveDmMaximumConcurrentOrdersFromSetting(
  raw: string | null | undefined
): number {
  const configured =
    raw != null && String(raw).trim() !== '' ? Number.parseInt(String(raw), 10) : Number.NaN;
  if (Number.isFinite(configured) && configured > 0) {
    return configured;
  }
  return DM_DEFAULT_MAX_CONCURRENT_ORDERS;
}

export function requireDmIdFromRequest(req: {
  user?: { id?: string };
}): number | null {
  const id = Number(req.user?.id);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export async function getBusinessSetting(key: string): Promise<string | null> {
  const row = await prisma.business_settings.findFirst({ where: { key } });
  return row?.value ?? null;
}

/**
 * Max active (concurrent) orders one driver may carry — from admin Business setup
 * (`dm_maximum_orders`), not a daily total.
 */
export async function getDmMaximumConcurrentOrders(): Promise<number> {
  const raw = await getBusinessSetting('dm_maximum_orders');
  return resolveDmMaximumConcurrentOrdersFromSetting(raw);
}

export async function countDmConcurrentAssignedOrders(
  deliveryManId: number,
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  if (!Number.isFinite(deliveryManId) || deliveryManId <= 0) return 0;
  return client.orders.count({
    where: {
      delivery_man_id: deliveryManId,
      order_status: { in: [...DM_CONCURRENT_ORDER_STATUSES] },
      order_type: { not: 'pos' },
    },
  });
}

/** Keeps `delivery_men.current_orders` aligned with live in-flight assignments (admin display / legacy). */
export async function syncDmCurrentOrdersCount(
  deliveryManId: number,
  client: Prisma.TransactionClient | typeof prisma = prisma
): Promise<number> {
  if (!Number.isFinite(deliveryManId) || deliveryManId <= 0) return 0;
  const count = await countDmConcurrentAssignedOrders(deliveryManId, client);
  await client.delivery_men.update({
    where: { id: BigInt(deliveryManId) },
    data: { current_orders: BigInt(count), updated_at: new Date() },
  });
  return count;
}

export async function deliveryManAtConcurrentOrderLimit(deliveryManId: number): Promise<boolean> {
  const max = await getDmMaximumConcurrentOrders();
  const active = await countDmConcurrentAssignedOrders(deliveryManId);
  return active >= max;
}

function parseFoodNameFromDetails(raw: string | null): string | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.name) {
      return String(parsed.name);
    }
  } catch {
    /* plain text fallback */
  }
  return null;
}

function formatAddressSnippet(raw: string | null): string | null {
  const parsed = parseDeliveryAddress(raw);
  if (!parsed) return null;
  const parts = [parsed.address, parsed.road, parsed.house, parsed.floor].filter(Boolean);
  return parts.join(', ') || null;
}

export type DmOrderListDispatchSummary = {
  title: string;
  restaurant_order_ref: string | null;
  gizra_order_id: string;
};

export type DmOrderListItem = {
  id: string;
  /** Gizra platform order id (same as `id`). */
  order_id: string;
  order_status: string;
  payment_method: string | null;
  order_amount: number;
  delivery_charge: number;
  schedule_at: string | null;
  created_at?: string | null;
  scheduled?: boolean;
  is_preorder?: boolean;
  schedule_timezone?: string;
  schedule_display?: string | null;
  restaurant_id: string;
  restaurant_name: string | null;
  customer_name: string | null;
  item_title: string | null;
  delivery_address_snippet: string | null;
  delivery_address: any;
  latitude: string | number | null;
  longitude: string | number | null;
  restaurant_address: string | null;
  restaurant_lat: string | number | null;
  restaurant_lng: string | number | null;
  restaurant_latitude: string | number | null;
  restaurant_longitude: string | number | null;
  restaurant_image_url: string | null;
  customer_image_url: string | null;
  restaurant?: any;
  delivery_address_data?: any;
  processing_time: string | null;
  cooking_time_minutes: number | null;
  processing_started_at: string | null;
  cooking_ready_by: string | null;
  cooking_minutes_remaining: number | null;
  is_manual_dispatch: boolean;
  order_source: string;
  order_source_label: string;
  gizra_order_id: string;
  restaurant_order_ref: string | null;
  /** Alias of restaurant_order_ref for clients that expect this key. */
  restaurant_order_number: string | null;
  /** Restaurant ticket when set, else gizra_order_id — show as main order # on cards. */
  display_order_number: string;
  /** Customer "Note to Driver" (הערה לשליח) from checkout. */
  delivery_instruction: string | null;
  order_note: string | null;
  dispatch_summary?: DmOrderListDispatchSummary | null;
} & Partial<OrderScheduleContract>;

const DEFAULT_RESTAURANT_IMAGE = 'default_logo.png';
const DEFAULT_CUSTOMER_IMAGE = 'def.png';

function driverRestaurantImageUrl(stored: string | null | undefined, fallback: string): string | null {
  return resolveOrderListRestaurantLogoUrl(stored) ?? resolveOrderListRestaurantLogoUrl(fallback);
}

async function loadFirstItemTitles(orderIds: bigint[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (orderIds.length === 0) return map;

  const details = await prisma.order_details.findMany({
    where: {
      order_id: { in: orderIds.map((id) => new Prisma.Decimal(id.toString())) },
    },
    orderBy: { id: 'asc' },
  });

  const foodIds = details
    .map((d) => (d.food_id != null ? Number(d.food_id) : null))
    .filter((id): id is number => id != null && !Number.isNaN(id));

  const foods =
    foodIds.length > 0
      ? await prisma.food.findMany({
          where: { id: { in: foodIds.map((id) => BigInt(id)) } },
          select: { id: true, name: true },
        })
      : [];
  const foodById = new Map(foods.map((f) => [Number(f.id), f.name]));

  for (const row of details) {
    const orderKey = row.order_id != null ? String(row.order_id) : '';
    if (!orderKey || map.has(orderKey)) continue;
    const foodId = row.food_id != null ? Number(row.food_id) : null;
    const title =
      (foodId != null ? foodById.get(foodId) : null) ??
      parseFoodNameFromDetails(row.food_details) ??
      'Order item';
    map.set(orderKey, title);
  }
  return map;
}

export async function mapOrdersForDeliveryManList(
  orderRows: orders[]
): Promise<DmOrderListItem[]> {
  if (orderRows.length === 0) return [];

  const restaurantIds = [
    ...new Set(orderRows.map((o) => Number(o.restaurant_id)).filter((id) => !Number.isNaN(id))),
  ];
  const userIds = [
    ...new Set(
      orderRows
        .map((o) => (o.user_id != null ? Number(o.user_id) : null))
        .filter((id): id is number => id != null && !Number.isNaN(id))
    ),
  ];

  const [restaurants, users, itemTitles] = await Promise.all([
    prisma.restaurants.findMany({
      where: { id: { in: restaurantIds.map((id) => BigInt(id)) } },
      select: {
        id: true,
        name: true,
        logo: true,
        cover_photo: true,
        address: true,
        latitude: true,
        longitude: true,
      },
    }),
    userIds.length
      ? prisma.users.findMany({
          where: { id: { in: userIds.map((id) => BigInt(id)) } },
          select: { id: true, f_name: true, l_name: true, image: true },
        })
      : Promise.resolve([]),
    loadFirstItemTitles(orderRows.map((o) => o.id)),
  ]);

  const restaurantById = new Map(
    restaurants.map((r) => [
      Number(r.id),
      {
        name: r.name,
        logo: r.logo,
        cover_photo: r.cover_photo,
        address: r.address,
        latitude: r.latitude,
        longitude: r.longitude,
      },
    ])
  );
  const userById = new Map(users.map((u) => [Number(u.id), u]));

  const addressRawByOrderId = new Map<string, string | null>();
  await Promise.all(
    orderRows.map(async (order) => {
      addressRawByOrderId.set(order.id.toString(), await resolveOrderDeliveryAddress(order));
    })
  );

  const tz = await getDefaultRestaurantTimeZone();

  return orderRows.map((order) => {
    const id = order.id.toString();
    const user = order.user_id != null ? userById.get(Number(order.user_id)) : undefined;
    const customerName = user
      ? [user.f_name, user.l_name].filter(Boolean).join(' ') || null
      : null;
    const addressRaw = addressRawByOrderId.get(id) ?? order.delivery_address;
    const parsed = parseDeliveryAddress(addressRaw);
    const restaurant = restaurantById.get(Number(order.restaurant_id));
    const restaurantImageStored =
      restaurant?.logo?.trim() || restaurant?.cover_photo?.trim() || DEFAULT_RESTAURANT_IMAGE;
    const customerImageStored = user?.image?.trim() || DEFAULT_CUSTOMER_IMAGE;

    const cookingTime = mapOrderCookingTimeForApi(order);
    const cardIdentity = driverOrderListCardIdentity(order);
    const scheduleFields = mapOrderScheduleContract(order, tz);
    const driverNotes = resolveDriverFacingOrderNotes({
      order_note: order.order_note,
      delivery_instruction: order.delivery_instruction,
      deliveryParsed: parsed,
    });

    return {
      id,
      order_status: order.order_status,
      payment_method: order.payment_method,
      order_amount: Number(order.order_amount) || 0,
      delivery_charge: Number(order.delivery_charge) || 0,
      ...scheduleFields,
      restaurant_id: String(order.restaurant_id),
      restaurant_name: restaurant?.name ?? null,
      customer_name: customerName,
      item_title: itemTitles.get(id) ?? null,
      delivery_address_snippet: formatAddressSnippet(addressRaw),
      delivery_address: parsed ?? addressRaw,
      delivery_address_data: parsed,
      latitude: parsed?.latitude ?? null,
      longitude: parsed?.longitude ?? null,
      restaurant_address: restaurant?.address ?? null,
      restaurant_lat: restaurant?.latitude ?? null,
      restaurant_lng: restaurant?.longitude ?? null,
      restaurant_latitude: restaurant?.latitude ?? null,
      restaurant_longitude: restaurant?.longitude ?? null,
      restaurant: restaurant
        ? {
            id: String(order.restaurant_id),
            name: restaurant.name,
            address: restaurant.address,
            latitude: restaurant.latitude,
            longitude: restaurant.longitude,
            logo: restaurant.logo,
            cover_photo: restaurant.cover_photo,
          }
        : null,
      restaurant_image_url:
        driverRestaurantImageUrl(restaurantImageStored, DEFAULT_RESTAURANT_IMAGE) ?? '',
      customer_image_url:
        resolveDriverOrderPartyImageUrl(customerImageStored, DEFAULT_CUSTOMER_IMAGE) ?? '',
      delivery_instruction: driverNotes.delivery_instruction,
      order_note: driverNotes.order_note,
      ...cardIdentity,
      ...cookingTime,
    };
  });
}

/** Restaurants whose orders this zone-wise DM may claim (PHP get_latest_orders). */
export async function getEligibleRestaurantIdsForDm(dm: {
  type: string;
  zone_id: Prisma.Decimal | null;
  restaurant_id: Prisma.Decimal | null;
}): Promise<number[]> {
  if (dm.type === 'restaurant_wise') {
    const rid = dm.restaurant_id != null ? Number(dm.restaurant_id) : NaN;
    return Number.isFinite(rid) ? [rid] : [];
  }

  const zoneId = dm.zone_id != null ? Number(dm.zone_id) : NaN;
  if (!Number.isFinite(zoneId)) return [];

  const zoneDecimal = new Prisma.Decimal(String(zoneId));

  const [commissionRestaurants, subscriptionRestaurants] = await Promise.all([
    prisma.restaurants.findMany({
      where: {
        zone_id: zoneDecimal,
        self_delivery_system: false,
        restaurant_model: { in: ['commission', 'none', 'unsubscribed'] },
      },
      select: { id: true },
    }),
    prisma.restaurants.findMany({
      where: {
        zone_id: zoneDecimal,
        restaurant_model: 'subscription',
      },
      select: { id: true },
    }),
  ]);

  const subscriptionIds = subscriptionRestaurants.map((r) => Number(r.id));
  let subscriptionEligible: number[] = [];
  if (subscriptionIds.length > 0) {
    const subs = await prisma.restaurant_subscriptions.findMany({
      where: {
        restaurant_id: { in: subscriptionIds },
        self_delivery: false,
        status: true,
      },
      select: { restaurant_id: true },
    });
    subscriptionEligible = subs.map((s) => Number(s.restaurant_id));
  }

  return [
    ...new Set([
      ...commissionRestaurants.map((r) => Number(r.id)),
      ...subscriptionEligible,
    ]),
  ];
}

export function buildLatestOrderStatusFilter(
  dmType: string,
  orderConfirmationModel: string
): Prisma.ordersWhereInput {
  if (orderConfirmationModel === 'deliveryman' && dmType === 'zone_wise') {
    return {
      order_status: { in: ['pending', 'confirmed', 'accepted', 'processing', 'handover'] },
    };
  }

  return {
    OR: [
      {
        order_status: 'pending',
        subscription_id: { not: null },
      },
      {
        order_status: { in: ['confirmed', 'accepted', 'processing', 'handover'] },
      },
    ],
  };
}

/** Scheduled delivery jobs visible to drivers (pool push + GET latest) this many minutes before `schedule_at`. */
export const DRIVER_SCHEDULE_POOL_WINDOW_MINUTES = 45;

/** @deprecated Prefer {@link passesDriverPoolSchedulePolicy} for driver pool paths. */
export function passesDriverScheduleWindow(order: orders): boolean {
  return passesDriverPoolSchedulePolicy(order);
}

/** 45-minute window applies only to genuine pre-orders; ASAP orders are not delayed by `schedule_at` alone. */
export function passesDriverPoolSchedulePolicy(order: orders): boolean {
  if (!isMarketplaceDeliveryPreorder(order)) return true;
  return passesScheduleWindow(order, DRIVER_SCHEDULE_POOL_WINDOW_MINUTES);
}

/** PHP Order::scopeOrderScheduledIn($interval) — scheduled within window or ASAP orders. */
export function passesScheduleWindow(order: orders, intervalMinutes: number): boolean {
  if (!order.schedule_at || !order.created_at) return true;

  const scheduleMs = order.schedule_at.getTime();
  const createdMs = order.created_at.getTime();
  if (scheduleMs === createdMs) return true;

  const now = Date.now();
  const windowEnd = now + intervalMinutes * 60 * 1000;
  if (scheduleMs <= now) return true;
  return scheduleMs >= now && scheduleMs <= windowEnd;
}

export function passesVehicleFilter(
  order: orders,
  dmVehicleId: number | null,
  dmType?: string
): boolean {
  // Socket/FCM `order_request` is broadcast on zone topics — all zone-wise DMs may be pinged.
  if (dmType === 'zone_wise') return true;
  if (dmVehicleId == null) return true;
  if (order.is_manual_dispatch) return true;
  if (order.vehicle_id == null) return true;
  return Number(order.vehicle_id) === dmVehicleId;
}

/** Pool orders a zone-wise DM may claim (restaurant allow-list or same zone on the order row). */
export function buildLatestOrdersAreaFilter(
  dm: {
    type: string;
    zone_id: Prisma.Decimal | null;
    restaurant_id: Prisma.Decimal | null;
  },
  restaurantIds: number[]
): Prisma.ordersWhereInput {
  if (dm.type === 'restaurant_wise') {
    const rid = dm.restaurant_id != null ? Number(dm.restaurant_id) : NaN;
    if (!Number.isFinite(rid)) return { id: BigInt(-1) };
    return { restaurant_id: new Prisma.Decimal(String(rid)) };
  }

  const zoneId = dm.zone_id != null ? Number(dm.zone_id) : NaN;
  const scopes: Prisma.ordersWhereInput[] = [];

  if (restaurantIds.length > 0) {
    scopes.push({
      restaurant_id: { in: restaurantIds.map((id) => new Prisma.Decimal(String(id))) },
    });
  }
  if (Number.isFinite(zoneId)) {
    scopes.push({ zone_id: new Prisma.Decimal(String(zoneId)) });
  }

  if (scopes.length === 0) return { id: BigInt(-1) };
  if (scopes.length === 1) return scopes[0]!;
  return { OR: scopes };
}

export function passesNotDigitalPending(order: orders): boolean {
  const digital = ['digital_payment', 'offline_payment'];
  if (
    order.payment_method &&
    digital.includes(order.payment_method) &&
    order.order_status === 'pending'
  ) {
    return false;
  }
  return true;
}
