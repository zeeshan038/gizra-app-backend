//NPM Packages
import {
  lockOrderForStatusChange,
  OrderStatusConflictError,
  refundCanceledOrderToWallet,
} from '../../utils/customerWallet/orderRefund';
import { Request, Response } from 'express';

//Prisma
import prisma from '../../config/database';

//Utils
import { getVendorContext } from '../../utils/vendor/context';
import { emitOrderStatusRealtime } from '../../sockets/orderRealtime';
import { subscribeVendorOrders } from '../../utils/vendor/order/sseHub';
import {
  ORDER_LIST_STATUSES,
  OrderListStatus,
  restaurantOrdersBase,
} from '../../utils/vendor/order/query';
import {
  buildVendorOrderListWhere,
  vendorOrderListOrderBy,
  VendorOrderQueueType,
} from '../../utils/vendor/order/orderQueue';
import { mapOrderSummary } from '../../utils/vendor/order/mapper';
import { loadVendorOrderFoodImageUrls } from '../../utils/vendor/order/listThumbnails';
import {
  mapOrderDetailLineItem,
  mapVendorOrderDetail,
  resolveOrderDeliveryAddress,
} from '../../utils/vendor/order/detailMapper';
import { listNotifiedDeliveryMenForZone } from '../../utils/admin/orders/assignDeliveryMan';
import { resolveProcessingTimeFromRequest } from '../../utils/vendor/order/cookingTime';
import {
  findCustomerForOrder,
  loadCustomersForOrders,
} from '../../utils/vendor/order/customers';
import { parseOrderIdParam } from '../../utils/vendor/order/params';
import {
  createOrderTransactionIfNeeded,
  ORDER_SETTLEMENT_TX_OPTIONS,
  OrderSettlementError,
} from '../../utils/order/createOrderTransaction';
import {
  creditReferrerOnFirstDeliveredOrder,
  incrementCustomerOrderCountOnDeliver,
} from '../../utils/consumer/referralHelpers';
import { buildOrderInvoice } from '../../utils/order/invoiceMapper';
import {
  buildKitchenNoteText,
  KITCHEN_NOTE_PRESETS,
  notifyCustomerKitchenNote,
} from '../../utils/vendor/order/kitchenNote';
import { notifyPosOfOrderChange } from '../../utils/pos/webhook/publisher';

//Schema
import {
  kitchenNoteSchema,
  orderListQuerySchema,
  pollOrdersQuerySchema,
  posOrderAckSchema,
  posTerminalHeartbeatSchema,
  posOrderHistoryQuerySchema,
  updateOrderStatusSchema,
} from '../../schemas/vendor/Order';
import { executePollRecentOrders } from '../../utils/vendor/order/pollRecentOrders';
import { recordPosOrderAcknowledgement } from '../../utils/vendor/order/posAcknowledgement';
import { recordPosTerminalHeartbeat } from '../../utils/pos/terminal/heartbeat';
import {
  applyPosHistorySearch,
  buildPosHistorySourceFilter,
  buildPosHistoryStatusFilter,
  countPosHistorySummary,
  mapPosHistoryOrders,
  PosHistorySource,
  PosHistoryStatus,
} from '../../utils/vendor/order/posHistory';


/**
 * @Description Get the counts of orders for each status
 * @Route GET /api/vendor/orders/counts
 * @Access Vendor
 */
export const getOrderCounts = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  try {
    const counts: Record<string, number> = {};

    for (const status of ORDER_LIST_STATUSES) {
      const where = buildVendorOrderListWhere({
        restaurantId: ctx.restaurantId,
        status,
      });
      counts[status] = await prisma.orders.count({ where });
    }

    return res.status(200).json({ status: true, data: counts });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Paginated marketplace order list for a status tab (excludes order_type=pos)
 * @Route GET /api/vendor/orders
 * @Access Vendor
 */
export const listOrders = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = orderListQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const { status, limit, offset, search, manual_only, type } = validated.value as {
    status: OrderListStatus;
    limit: number;
    offset: number;
    search?: string;
    manual_only?: string;
    type?: VendorOrderQueueType;
  };

  try {
    const listScope = buildVendorOrderListWhere({
      restaurantId: ctx.restaurantId,
      status,
      queueType: type,
    });

    const andParts: any[] = [listScope];

    if (manual_only === 'true') {
      andParts.push({ is_manual_dispatch: true });
    }

    if (search?.trim()) {
      const q = search.trim();
      const idSearch = Number(q);
      if (!Number.isNaN(idSearch)) {
        andParts.push({ id: BigInt(idSearch) });
      } else {
        andParts.push({
          OR: [
            { restaurant_order_ref: { contains: q, mode: 'insensitive' } },
            { order_status: { contains: q, mode: 'insensitive' } },
            { delivery_address: { contains: q, mode: 'insensitive' } },
          ],
        });
      }
    }

    const where = andParts.length === 1 ? andParts[0] : { AND: andParts };

    const [total, orders] = await Promise.all([
      prisma.orders.count({ where }),
      prisma.orders.findMany({
        where,
        orderBy: vendorOrderListOrderBy(status, type),
        skip: offset,
        take: limit,
      }),
    ]);

    const customers = await loadCustomersForOrders(orders);
    const foodImageUrls = await loadVendorOrderFoodImageUrls(orders);
    const data = orders.map((order) =>
      mapOrderSummary(
        order,
        findCustomerForOrder(order, customers),
        foodImageUrls.get(Number(order.id)) ?? null
      )
    );

    return res.status(200).json({
      status: true,
      data: {
        total,
        limit,
        offset,
        orders: data,
      },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description SSE stream of new marketplace orders for the vendor restaurant (Web Panel alerts)
 * @Route GET /api/vendor/orders/events
 * @Access Vendor
 */
export const streamVendorOrderEvents = (req: Request, res: Response): void => {
  const ctx = getVendorContext(req);
  if (!ctx?.restaurantId) {
    res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
    return;
  }
  subscribeVendorOrders(ctx.restaurantId, req, res);
};


/**
 * @Description Poll pending/confirmed orders with id greater than after_id (optional POS fallback)
 * @Route GET /api/vendor/orders/recent
 * @Access Vendor
 */
export const pollRecentOrders = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = pollOrdersQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const { after_id, limit, include_unacked, unacked_after_id, terminal_id, app_version } =
    validated.value as {
      after_id: number;
      limit: number;
      include_unacked: string;
      unacked_after_id: number;
      terminal_id?: string;
      app_version?: string;
    };

  try {
    const includeUnacked = include_unacked === 'true' || include_unacked === '1';
    const result = await executePollRecentOrders({
      restaurantId: ctx.restaurantId,
      vendorId: ctx.vendorId,
      after_id,
      limit,
      include_unacked: includeUnacked,
      unacked_after_id,
      terminal_id,
      app_version,
    });

    const data: Record<string, unknown> = {
      orders: result.orders,
      latest_id: result.latest_id,
    };
    if (includeUnacked) {
      data.limit = result.limit;
      data.unacked_returned = result.unacked_returned ?? 0;
      data.unacked_has_more = Boolean(result.unacked_has_more);
      if (result.next_unacked_after_id != null) {
        data.next_unacked_after_id = result.next_unacked_after_id;
      }
    }

    return res.status(200).json({
      status: true,
      data,
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description POS presence heartbeat when not polling orders (same registration as poll heartbeat).
 * @Route POST /api/vendor/orders/pos-heartbeat
 * @Access Vendor
 */
export const posTerminalHeartbeat = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = posTerminalHeartbeatSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const { terminal_id, app_version } = validated.value;
  const result = await recordPosTerminalHeartbeat({
    restaurantId: ctx.restaurantId,
    vendorId: ctx.vendorId,
    terminalId: terminal_id,
    appVersion: app_version,
  });
  if (!result.ok) {
    return res.status(400).json({ status: false, msg: result.code, code: result.code });
  }

  return res.status(200).json({
    status: true,
    data: {
      restaurant_id: ctx.restaurantId,
      terminal_id: terminal_id.trim(),
    },
  });
};

/**
 * @Description Record Flutter/vendor POS receipt of an incoming order (not accept/confirm).
 * @Route POST /api/vendor/orders/:id/pos-ack
 * @Access Vendor
 */
export const acknowledgePosOrder = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = posOrderAckSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const orderId = parseOrderIdParam(req);
  if (!orderId) {
    return res.status(400).json({ status: false, msg: 'Order id required' });
  }

  const { event_id, source, terminal_id } = validated.value;

  try {
    const result = await recordPosOrderAcknowledgement({
      restaurantId: ctx.restaurantId,
      vendorId: ctx.vendorId,
      orderId: BigInt(orderId),
      event_id,
      source,
      terminal_id,
    });

    if (!result.ok) {
      const status =
        result.code === 'order_not_found'
          ? 404
          : result.code === 'invalid_event_id'
            ? 400
            : result.code === 'terminal_order'
              ? 409
              : 400;
      return res.status(status).json({
        status: false,
        msg: result.code,
        code: result.code,
      });
    }

    return res.status(200).json({
      status: true,
      msg: result.first_ack ? 'POS acknowledgement recorded' : 'Already acknowledged',
      data: {
        order_id: orderId,
        acknowledged_at: result.acknowledged_at.toISOString(),
        first_ack: result.first_ack,
      },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Order detail with line items for the authenticated vendor restaurant
 * @Route GET /api/vendor/orders/:id
 * @Access Vendor
 */
export const getOrderDetails = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const orderId = parseOrderIdParam(req);
  if (!orderId) {
    return res.status(400).json({ status: false, msg: 'Order id required' });
  }

  try {
    const order = await prisma.orders.findFirst({
      where: {
        id: BigInt(orderId),
        ...restaurantOrdersBase(ctx.restaurantId),
      },
    });

    if (!order) {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    const details = await prisma.order_details.findMany({
      where: { order_id: Number(order.id) },
    });

    const foodIds = details.map((d) => Number(d.food_id)).filter(Boolean);
    const foods = foodIds.length
      ? await prisma.food.findMany({
          where: { id: { in: foodIds.map((id) => BigInt(id)) } },
          select: { id: true, name: true, image: true, variations: true },
        })
      : [];

    let customer: {
      f_name: string | null;
      l_name: string | null;
      phone: string | null;
      email: string | null;
      orders_count?: number;
    } | null = null;

    if (order.user_id) {
      const userId = BigInt(Number(order.user_id));
      const [userRow, ordersCount] = await Promise.all([
        prisma.users.findUnique({
          where: { id: userId },
          select: { f_name: true, l_name: true, phone: true, email: true },
        }),
        prisma.orders.count({ where: { user_id: order.user_id } }),
      ]);
      if (userRow) {
        customer = { ...userRow, orders_count: ordersCount };
      }
    }

    const lineItems = details.map((row) => {
      const foodRow = foods.find((f) => Number(f.id) === Number(row.food_id));
      return mapOrderDetailLineItem(row, foodRow);
    });

    const restaurant = await prisma.restaurants.findUnique({
      where: { id: BigInt(Number(order.restaurant_id)) },
      select: {
        name: true,
        address: true,
        logo: true,
        latitude: true,
        longitude: true,
        zone_id: true,
      },
    });

    const zoneId =
      restaurant?.zone_id != null
        ? Number(restaurant.zone_id)
        : order.zone_id != null
          ? Number(order.zone_id)
          : null;

    const [deliveryMan, zone, notified_delivery_men] = await Promise.all([
      order.delivery_man_id
        ? prisma.delivery_men.findUnique({
            where: { id: BigInt(Number(order.delivery_man_id)) },
            select: { id: true, f_name: true, l_name: true, phone: true, email: true, image: true },
          })
        : Promise.resolve(null),
      zoneId != null
        ? prisma.zones.findUnique({
            where: { id: BigInt(zoneId) },
            select: { name: true },
          })
        : Promise.resolve(null),
      order.is_manual_dispatch && !order.delivery_man_id
        ? listNotifiedDeliveryMenForZone(zoneId)
        : Promise.resolve([]),
    ]);

    const deliveryAddress = await resolveOrderDeliveryAddress(order);
    const orderForDetail = deliveryAddress
      ? { ...order, delivery_address: deliveryAddress }
      : order;

    return res.status(200).json({
      status: true,
      data: mapVendorOrderDetail(orderForDetail, customer, lineItems, restaurant, {
        deliveryMan,
        notified_delivery_men,
        zone_name: zone?.name ?? null,
      }),
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Order invoice payload for browser/thermal print (legacy PHP generate-invoice). Frontend renders and prints; backend only returns receipt JSON.
 * @Route GET /api/vendor/orders/:id/invoice
 * @Access Vendor
 */
export const getOrderInvoice = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const orderId = parseOrderIdParam(req);
  if (!orderId) {
    return res.status(400).json({ status: false, msg: 'Order id required' });
  }

  try {
    const order = await prisma.orders.findFirst({
      where: {
        id: BigInt(orderId),
        ...restaurantOrdersBase(ctx.restaurantId),
      },
    });

    if (!order) {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    const data = await buildOrderInvoice(order, { restaurantId: ctx.restaurantId });
    if (!data) {
      return res.status(404).json({ status: false, msg: 'Invoice not available for this order' });
    }

    return res.status(200).json({
      status: true,
      msg: 'Invoice fetched successfully',
      data,
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description POS kitchen note — save & notify customer (presets + free text). No schema change; notifies via chat + FCM (legacy Flutter used message/send).
 * @Route POST /api/vendor/orders/:id/kitchen-note
 * @Access Vendor
 * @Body note — full text e.g. "Item out of stock • Running 10 min late"
 * @Body notes — optional string[] chips; joined with " • " if note omitted
 */
export const sendKitchenNote = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = kitchenNoteSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const note = buildKitchenNoteText(validated.value);
  if (!note) {
    return res.status(400).json({ status: false, msg: 'Kitchen note cannot be empty' });
  }

  const orderId = parseOrderIdParam(req);
  if (!orderId) {
    return res.status(400).json({ status: false, msg: 'Order id required' });
  }

  try {
    const order = await prisma.orders.findFirst({
      where: {
        id: BigInt(orderId),
        ...restaurantOrdersBase(ctx.restaurantId),
      },
    });

    if (!order) {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    const restaurant = await prisma.restaurants.findUnique({
      where: { id: BigInt(ctx.restaurantId) },
      select: { name: true },
    });

    const notify = await notifyCustomerKitchenNote({
      order,
      vendorId: ctx.vendorId,
      restaurantName: restaurant?.name ?? 'Restaurant',
      note,
    });

    return res.status(200).json({
      status: true,
      msg: 'Kitchen note sent to customer',
      data: {
        order_id: order.id.toString(),
        note,
        presets: [...KITCHEN_NOTE_PRESETS],
        chat_sent: notify.chat_sent,
        push_sent: notify.push_sent,
      },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Update marketplace order workflow status (confirm, processing, handover, delivered, cancel)
 * @Route PUT /api/vendor/orders/:id/status
 * @Access Vendor
 */
export const updateOrderStatus = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = updateOrderStatusSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const { status, cancellation_reason } = validated.value;
  const orderId = parseOrderIdParam(req);
  if (!orderId) {
    return res.status(400).json({ status: false, msg: 'Order id required' });
  }

  try {
    const order = await prisma.orders.findFirst({
      where: {
        id: BigInt(orderId),
        ...restaurantOrdersBase(ctx.restaurantId),
      },
    });

    if (!order) {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    const isManualDispatch = Boolean(order.is_manual_dispatch);

    if (status === 'picked_up' && !isManualDispatch) {
      return res.status(400).json({
        status: false,
        msg: 'Out for delivery is updated by the assigned driver for online orders',
      });
    }

    if (order.picked_up && status !== 'canceled') {
      if (!isManualDispatch) {
        return res.status(400).json({
          status: false,
          msg: 'Cannot change status after order was picked up by delivery',
        });
      }
      if (status !== 'delivered') {
        return res.status(400).json({
          status: false,
          msg: 'Manual dispatch orders can only be marked delivered after out for delivery',
        });
      }
    }

    if (
      status === 'delivered' &&
      isManualDispatch &&
      order.order_type === 'delivery' &&
      order.order_status !== 'picked_up'
    ) {
      return res.status(400).json({
        status: false,
        msg: 'Mark the order as out for delivery before delivered',
      });
    }

    const now = new Date();
    const updateData: Record<string, unknown> = {
      order_status: status,
      updated_at: now,
    };

    const restaurantZone = await prisma.restaurants.findUnique({
      where: { id: BigInt(Number(order.restaurant_id)) },
      select: { zone_id: true },
    });
    if (restaurantZone?.zone_id != null) {
      updateData.zone_id = Number(restaurantZone.zone_id);
    }

    if (status === 'confirmed') updateData.confirmed = now;
    if (status === 'accepted') updateData.accepted = now;
    if (status === 'processing') {
      const cookingMinutes = resolveProcessingTimeFromRequest(req.body);
      if (!cookingMinutes) {
        return res.status(400).json({
          status: false,
          msg:
            'processing_time is required when starting cooking (minutes until food is ready). Do not use delivery_time as a substitute.',
        });
      }
      updateData.processing = now;
      updateData.processing_time = cookingMinutes;
      if (order.confirmed == null) updateData.confirmed = now;
    }
    if (status === 'handover') updateData.handover = now;
    if (status === 'picked_up') updateData.picked_up = now;
    if (status === 'delivered') {
      if (order.delivered == null) updateData.delivered = now;
      updateData.payment_status = 'paid';
    }
    if (status === 'canceled') {
      updateData.canceled = now;
      updateData.canceled_by = 'restaurant';
      if (cancellation_reason) updateData.cancellation_reason = cancellation_reason;
    }

    // Re-marking a delivered order must not count the delivery twice.
    const firstDelivery = order.delivered == null;

    const updated = await prisma.$transaction(async (tx) => {
      await lockOrderForStatusChange(tx, order, status);
      if (status === 'delivered') {
        const isCod = order.payment_method === 'cash_on_delivery';
        // Match PHP vendor deliver: COD → restaurant cash-in-hand; else admin/digital path.
        const settled = await createOrderTransactionIfNeeded(
          tx,
          order.id,
          isCod ? 'restaurant' : 'admin'
        );
        if (!settled) {
          throw new OrderSettlementError();
        }
      }

      const row = await tx.orders.update({
        where: { id: order.id },
        data: updateData,
      });

      if (status === 'canceled') await refundCanceledOrderToWallet(tx, row);

      if (status === 'delivered' && firstDelivery) {
        const { creditWeeklyDeliveryIfEligible } = await import(
          '../../utils/deliveryman/weeklyTarget/credits'
        );
        await creditWeeklyDeliveryIfEligible(tx, row);
        const { creditMonthlyDeliveryIfEligible } = await import(
          '../../utils/deliveryman/monthlyLeaderboard/credits'
        );
        await creditMonthlyDeliveryIfEligible(tx, row);
      }

      if (status === 'delivered' && firstDelivery) {
        await tx.restaurants.update({
          where: { id: BigInt(Number(row.restaurant_id)) },
          data: { order_count: { increment: 1 }, updated_at: now },
        });
        await creditReferrerOnFirstDeliveredOrder(tx, row);
        await incrementCustomerOrderCountOnDeliver(tx, row.user_id, row.is_guest);
      }

      return row;
    }, ORDER_SETTLEMENT_TX_OPTIONS);

    emitOrderStatusRealtime(updated);
    void notifyPosOfOrderChange(updated, order.order_status);

    if (status === 'canceled') {
      const { triggerOrderCancellationWhatsappSafe } = await import(
        '../../utils/whatsapp/cancelledOrderWhatsapp'
      );
      triggerOrderCancellationWhatsappSafe(updated, {
        expectedRestaurantId: ctx.restaurantId,
      });
    }

    return res.status(200).json({
      status: true,
      msg: `Order status updated to ${status}`,
      data: mapOrderSummary(updated, null),
    });
  } catch (e: any) {
    if (e instanceof OrderStatusConflictError) {
      return res.status(e.statusCode).json({ status: false, msg: e.message });
    }
    if (e instanceof OrderSettlementError) {
      return res.status(400).json({ status: false, msg: e.message });
    }
    console.error('[vendor] order status update failed', orderId, e);
    return res.status(500).json({ status: false, msg: 'Could not update the order status. Please refresh and try again.' });
  }
};

/**
 * @Description Update cooking duration while order is in kitchen (resets timer from now)
 * @Route PUT /api/vendor/orders/:id/cooking-time
 * @Access Vendor
 */
export const updateOrderCookingTime = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const orderId = parseOrderIdParam(req);
  if (!orderId) {
    return res.status(400).json({ status: false, msg: 'Order id required' });
  }

  const cookingMinutes = resolveProcessingTimeFromRequest(req.body);
  if (!cookingMinutes) {
    return res.status(400).json({
      status: false,
      msg: 'processing_time (minutes) is required',
    });
  }

  try {
    const order = await prisma.orders.findFirst({
      where: {
        id: BigInt(orderId),
        ...restaurantOrdersBase(ctx.restaurantId),
      },
    });

    if (!order) {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    if (order.order_status !== 'processing') {
      return res.status(400).json({
        status: false,
        msg: 'Cooking time can only be updated while order status is processing',
      });
    }

    const now = new Date();
    const updated = await prisma.orders.update({
      where: { id: order.id },
      data: {
        processing_time: cookingMinutes,
        processing: now,
        updated_at: now,
      },
    });

    emitOrderStatusRealtime(updated);

    return res.status(200).json({
      status: true,
      msg: 'Cooking time updated',
      data: mapOrderSummary(updated, null),
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};

/**
 * @Description Order history api for POS app
 * @Route GET /api/vendor/orders/pos-history
 * @Access Vendor
 */
export const getPosOrderHistory = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const validated = posOrderHistoryQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(', '),
    });
  }

  const raw = validated.value as {
    source: PosHistorySource;
    status: PosHistoryStatus;
    limit: number;
    offset: number;
    search?: string;
    include_summary: boolean | string;
  };
  const { source, status, limit, offset, search } = raw;
  const include_summary =
    raw.include_summary === true ||
    raw.include_summary === 'true' ||
    raw.include_summary === '1';

  try {
    let where: any = {
      ...restaurantOrdersBase(ctx.restaurantId),
      ...buildPosHistorySourceFilter(source),
      ...buildPosHistoryStatusFilter(status, source),
    };
    where = applyPosHistorySearch(where, search);

    const [total, orders, summary] = await Promise.all([
      prisma.orders.count({ where }),
      prisma.orders.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: offset,
        take: limit,
      }),
      include_summary ? countPosHistorySummary(ctx.restaurantId, source) : Promise.resolve(null),
    ]);

    const customers = await loadCustomersForOrders(orders);
    const orderRows = await mapPosHistoryOrders(orders, customers);

    return res.status(200).json({
      status: true,
      data: {
        source,
        status,
        summary: summary ?? undefined,
        total,
        limit,
        offset,
        orders: orderRows,
      },
    });
  } catch (e: any) {
    return res.status(500).json({ status: false, msg: e.message });
  }
};