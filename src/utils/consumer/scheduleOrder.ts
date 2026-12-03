import prisma from '../../config/database';
import { formatTime } from '../vendor/restaurantSetup/helpers';
import {
  getBusinessSettingFlag,
  getBusinessSettingNumber,
  businessSettingFlagOn,
} from './businessSettings';
import { getBusinessSetting } from './businessSettings';
import {
  closedAvailability,
  isRestaurantOpenAtInstant,
  isScheduleAtWithinTimedPause,
  loadWeeklySchedulesByRestaurantId,
  type RestaurantAvailability,
  type RestaurantPauseFields,
  type WeeklyScheduleRow,
} from './restaurantAvailability';

export class ScheduleOrderValidationError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 403,
    public readonly code = 'schedule_at',
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ScheduleOrderValidationError';
  }
}

export type ConsumerScheduleItem = {
  day: number;
  opening_time: string;
  closing_time: string;
};

export type ConsumerScheduleOrderFields = {
  schedule_order: boolean;
  instant_order: boolean;
  schedule_order_enabled: boolean;
  instant_order_enabled: boolean;
  customer_date_order_sratus: boolean;
  customer_order_date: number;
  can_schedule: boolean;
  preorder_available: boolean;
  schedules: ConsumerScheduleItem[];
};

export function formatConsumerWeeklySchedules(rows: WeeklyScheduleRow[]): ConsumerScheduleItem[] {
  return rows
    .map((row) => {
      const opening_time = formatTime(row.opening_time);
      const closing_time = formatTime(row.closing_time);
      if (!opening_time || !closing_time) return null;
      return {
        day: Number(row.day),
        opening_time,
        closing_time,
      };
    })
    .filter((row): row is ConsumerScheduleItem => row != null);
}

export function computeCanSchedule(params: {
  globalScheduleEnabled: boolean;
  restaurantScheduleOn: boolean;
  availability: RestaurantAvailability;
}): { can_schedule: boolean; preorder_available: boolean } {
  if (!params.globalScheduleEnabled || !params.restaurantScheduleOn) {
    return { can_schedule: false, preorder_available: false };
  }
  if (params.availability.can_order) {
    return { can_schedule: true, preorder_available: false };
  }
  if (params.availability.next_open_at) {
    return { can_schedule: true, preorder_available: true };
  }
  return { can_schedule: false, preorder_available: false };
}

export async function resolveGlobalScheduleFlags(): Promise<{
  schedule_order_enabled: boolean;
  instant_order_enabled: boolean;
  customer_date_order_sratus: boolean;
  customer_order_date: number;
  schedule_slot_duration_minutes: number;
}> {
  const [
    scheduleRaw,
    instantRaw,
    customerDateStatusRaw,
    customerDateRaw,
    slotDuration,
  ] = await Promise.all([
    getBusinessSetting('schedule_order'),
    getBusinessSetting('instant_order'),
    getBusinessSetting('customer_date_order_sratus'),
    getBusinessSettingNumber('customer_order_date', 0),
    getBusinessSettingNumber('schedule_order_slot_duration', 30),
  ]);
  return {
    schedule_order_enabled: businessSettingFlagOn(scheduleRaw),
    instant_order_enabled: businessSettingFlagOn(instantRaw),
    customer_date_order_sratus:
      customerDateStatusRaw === '1' || customerDateStatusRaw === 'true',
    customer_order_date: Number(customerDateRaw) || 0,
    schedule_slot_duration_minutes: Math.max(0, Number(slotDuration) || 0) || 30,
  };
}

function resolveMaxScheduleHorizonDays(
  global: { customer_date_order_sratus: boolean; customer_order_date: number },
  restaurant: {
    customer_date_order_sratus?: boolean | null;
    customer_order_date?: number | bigint | null;
  } | null
): number {
  let days = 90;
  if (global.customer_date_order_sratus && global.customer_order_date > 0) {
    days = Math.min(days, global.customer_order_date);
  }
  if (restaurant?.customer_date_order_sratus && Number(restaurant.customer_order_date) > 0) {
    days = Math.min(days, Number(restaurant.customer_order_date));
  }
  return Math.max(1, days);
}

function maxScheduleInstantFromNow(now: Date, horizonDays: number): number {
  return now.getTime() + horizonDays * 86_400_000;
}

export async function buildConsumerScheduleOrderFields(input: {
  restaurantId: bigint;
  restaurantScheduleOn: boolean;
  active: boolean;
  availability: RestaurantAvailability;
  pause?: RestaurantPauseFields;
  schedules?: WeeklyScheduleRow[];
  restaurantConfig?: {
    instant_order?: boolean | null;
    customer_date_order_sratus?: boolean | null;
    customer_order_date?: number | bigint | null;
  } | null;
}): Promise<ConsumerScheduleOrderFields> {
  const global = await resolveGlobalScheduleFlags();
  const scheduleMap =
    input.schedules != null
      ? null
      : await loadWeeklySchedulesByRestaurantId([input.restaurantId]);
  const weekly =
    input.schedules ?? scheduleMap?.get(input.restaurantId.toString()) ?? [];
  const { can_schedule, preorder_available } = computeCanSchedule({
    globalScheduleEnabled: global.schedule_order_enabled,
    restaurantScheduleOn: input.restaurantScheduleOn,
    availability: input.availability,
  });

  return {
    schedule_order: input.restaurantScheduleOn && global.schedule_order_enabled,
    instant_order: Boolean(input.restaurantConfig?.instant_order) && global.instant_order_enabled,
    schedule_order_enabled: global.schedule_order_enabled,
    instant_order_enabled: global.instant_order_enabled,
    customer_date_order_sratus:
      Boolean(input.restaurantConfig?.customer_date_order_sratus) ||
      global.customer_date_order_sratus,
    customer_order_date: Number(input.restaurantConfig?.customer_order_date) || global.customer_order_date,
    can_schedule,
    preorder_available,
    schedules: formatConsumerWeeklySchedules(weekly),
  };
}

export type RestaurantScheduleRow = {
  id: bigint;
  schedule_order: boolean;
  active: boolean;
  paused_until?: Date | null;
  pause_message?: string | null;
  pause_type?: string | null;
};

export async function loadConsumerScheduleFieldsMap(
  restaurants: RestaurantScheduleRow[],
  availabilityMap: Map<string, RestaurantAvailability>
): Promise<Map<string, ConsumerScheduleOrderFields>> {
  const out = new Map<string, ConsumerScheduleOrderFields>();
  if (!restaurants.length) return out;

  const global = await resolveGlobalScheduleFlags();
  const [scheduleMap, configRows] = await Promise.all([
    loadWeeklySchedulesByRestaurantId(restaurants.map((r) => r.id)),
    prisma.restaurant_configs.findMany({
      where: { restaurant_id: { in: restaurants.map((r) => Number(r.id)) } },
      select: {
        restaurant_id: true,
        instant_order: true,
        customer_date_order_sratus: true,
        customer_order_date: true,
      },
    }),
  ]);
  const configByRid = new Map(
    configRows.map((c) => [String(Number(c.restaurant_id)), c])
  );

  for (const r of restaurants) {
    const key = r.id.toString();
    const availability =
      availabilityMap.get(key) ??
      closedAvailability(r.active === false);
    const cfg = configByRid.get(key);
    const { can_schedule, preorder_available } = computeCanSchedule({
      globalScheduleEnabled: global.schedule_order_enabled,
      restaurantScheduleOn: Boolean(r.schedule_order),
      availability,
    });
    out.set(key, {
      schedule_order: Boolean(r.schedule_order) && global.schedule_order_enabled,
      instant_order: Boolean(cfg?.instant_order) && global.instant_order_enabled,
      schedule_order_enabled: global.schedule_order_enabled,
      instant_order_enabled: global.instant_order_enabled,
      customer_date_order_sratus:
        Boolean(cfg?.customer_date_order_sratus) || global.customer_date_order_sratus,
      customer_order_date: Number(cfg?.customer_order_date) || global.customer_order_date,
      can_schedule,
      preorder_available,
      schedules: formatConsumerWeeklySchedules(scheduleMap.get(key) ?? []),
    });
  }
  return out;
}

export async function loadRestaurantConfigForSchedule(
  restaurantId: number
): Promise<{
  instant_order: boolean;
  customer_date_order_sratus: boolean;
  customer_order_date: number;
} | null> {
  const row = await prisma.restaurant_configs.findFirst({
    where: { restaurant_id: restaurantId },
    select: {
      instant_order: true,
      customer_date_order_sratus: true,
      customer_order_date: true,
    },
  });
  if (!row) return null;
  return {
    instant_order: Boolean(row.instant_order),
    customer_date_order_sratus: Boolean(row.customer_date_order_sratus),
    customer_order_date: Number(row.customer_order_date) || 0,
  };
}

export type ValidateScheduleAtInput = {
  scheduleAt: Date;
  restaurant: {
    id: bigint;
    schedule_order: boolean;
    active: boolean;
    paused_until?: Date | null;
    pause_message?: string | null;
    pause_type?: string | null;
  };
  restaurantConfig?: {
    instant_order?: boolean;
    customer_date_order_sratus?: boolean;
    customer_order_date?: number;
  } | null;
  schedules: WeeklyScheduleRow[];
  timeZone: string;
  now?: Date;
};

/** Throws PlaceOrderError when schedule_at is invalid for checkout. */
export async function assertScheduleAtAllowed(input: ValidateScheduleAtInput): Promise<void> {
  const now = input.now ?? new Date();
  const global = await resolveGlobalScheduleFlags();

  if (!global.schedule_order_enabled) {
    throw new ScheduleOrderValidationError('Schedule order is disabled', 403, 'schedule_at');
  }
  if (!input.restaurant.schedule_order) {
    throw new ScheduleOrderValidationError(
      'Scheduled orders are not available for this restaurant',
      403,
      'schedule_at'
    );
  }

  const scheduleMs = input.scheduleAt.getTime();
  if (scheduleMs < now.getTime() - 5 * 60 * 1000) {
    throw new ScheduleOrderValidationError('You cannot schedule an order in the past', 403, 'order_time');
  }

  const horizonDays = resolveMaxScheduleHorizonDays(global, input.restaurantConfig ?? null);
  if (scheduleMs > maxScheduleInstantFromNow(now, horizonDays)) {
    throw new ScheduleOrderValidationError(
      `You can only schedule within the next ${horizonDays} day(s)`,
      403,
      'schedule_at'
    );
  }

  if (isScheduleAtWithinTimedPause(input.scheduleAt, input.restaurant.paused_until, now)) {
    throw new ScheduleOrderValidationError(
      'Restaurant is temporarily closed at the selected time',
      403,
      'order_time',
      {
        is_temporarily_closed: true,
        paused_until: input.restaurant.paused_until
          ? new Date(input.restaurant.paused_until).toISOString()
          : null,
        pause_message: input.restaurant.pause_message ?? null,
        pause_type: input.restaurant.pause_type ?? null,
      }
    );
  }

  if (!isRestaurantOpenAtInstant(input.scheduleAt, input.timeZone, input.schedules)) {
    throw new ScheduleOrderValidationError('Restaurant is closed at the selected time', 403, 'order_time');
  }
}

export async function assertInstantOrderAllowed(
  restaurantConfig: { instant_order?: boolean } | null | undefined
): Promise<void> {
  const globalInstant = await getBusinessSettingFlag('instant_order');
  const restaurantInstant =
    restaurantConfig == null ? true : Boolean(restaurantConfig.instant_order);
  if (!globalInstant || !restaurantInstant) {
    throw new ScheduleOrderValidationError(
      'Instant order is not available. Please choose a scheduled time.',
      403,
      'instant_order'
    );
  }
}