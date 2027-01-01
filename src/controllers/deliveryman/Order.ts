import {
  lockOrderForStatusChange,
  OrderStatusConflictError,
  refundCanceledOrderToWallet,
} from '../../utils/customerWallet/orderRefund';
import { Request, Response } from 'express';
import prisma from '../../config/database';
import { dmMyOrdersQuerySchema, dmUpdateOrderStatusSchema } from '../../schemas/deliveryman/Order';
import { emitOrderStatusRealtime } from '../../sockets/orderRealtime';
import { notifyPosOfOrderChange } from '../../utils/pos/webhook/publisher';
import {
  createOrderTransactionIfNeeded,
  ORDER_SETTLEMENT_TX_OPTIONS,
  OrderSettlementError,
} from '../../utils/order/createOrderTransaction';
import {
  creditReferrerOnFirstDeliveredOrder,
  incrementCustomerOrderCountOnDeliver,
} from '../../utils/consumer/referralHelpers';
import {
  buildLatestOrderStatusFilter,
  buildLatestOrdersAreaFilter,
  DM_ACTIVE_ORDER_STATUSES,
  DM_CONCURRENT_ORDER_STATUSES,
  countDmConcurrentAssignedOrders,
  getBusinessSetting,
  getDmMaximumConcurrentOrders,
  syncDmCurrentOrdersCount,
  getEligibleRestaurantIdsForDm,
  mapOrdersForDeliveryManList,
  passesDriverPoolSchedulePolicy,
  passesNotDigitalPending,
  passesVehicleFilter,
  requireDmIdFromRequest,
} from '../../utils/deliveryman/orderHelpers';
import {
  buildDeliveryManMyOrdersWhere,
  mapMyOrdersForDeliveryMan,
} from '../../utils/deliveryman/myOrdersHelpers';
import {
  buildDeliveryManOrderDetail,
  deliveryManCanViewOrder,
} from '../../utils/deliveryman/orderDetailMapper';
import {
  applyOrderListSearchFilter,
  paginationSkip,
} from '../../utils/consumer/orderListHelpers';
import {
  getIgnoredPoolOrderIdSet,
  recordDeliveryManIgnoredPoolOrder,
} from '../../utils/deliveryman/ignoredPoolOrders';

/**
 * @Description Active (current) orders assigned to the delivery man — home card / My Orders
 * @Route GET /api/delivery-man/orders/active
 * @Access Private (Delivery Man)
 */
export const getActiveOrders = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = requireDmIdFromRequest(req);
  if (deliveryManId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }

  try {
    const orders = await prisma.orders.findMany({
      where: {
        delivery_man_id: deliveryManId,
        order_status: { in: [...DM_ACTIVE_ORDER_STATUSES] },
        order_type: { not: 'pos' },
      },
      orderBy: [{ accepted: 'desc' }, { schedule_at: 'desc' }, { id: 'desc' }],
    });

    const data = await mapOrdersForDeliveryManList(orders);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Description My Orders — completed / past deliveries (Figma list)
 * @Route GET /api/delivery-man/orders/history
 * @Access Private (Delivery Man)
 */
export const getMyOrders = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = requireDmIdFromRequest(req);
  if (deliveryManId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }

  const validated = dmMyOrdersQuerySchema.validate(req.query, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }

  const { limit, offset, page, search } = validated.value as {
    limit: number;
    offset: number;
    page?: number;
    search?: string;
  };
  const pageNum = page ?? offset;

  try {
    let where = buildDeliveryManMyOrdersWhere(deliveryManId);
    where = await applyOrderListSearchFilter(where, search, prisma);

    const skip = paginationSkip(limit, pageNum);

    const [total_size, orders] = await Promise.all([
      prisma.orders.count({ where }),
      prisma.orders.findMany({
        where,
        orderBy: [{ schedule_at: 'desc' }, { id: 'desc' }],
        skip,
        take: limit,
      }),
    ]);

    const list = await mapMyOrdersForDeliveryMan(orders);

    return res.status(200).json({
      status: true,
      msg: 'Success',
      data: {
        total_size,
        limit,
        offset: pageNum,
        orders: list,
      },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};


/**
 * @Description Order detail for request / active delivery screens (restaurant, customer, items, pricing)
 * @Route GET /api/delivery-man/orders/:id
 * @Access Private (Delivery Man)
 */
export const getOrderDetails = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = requireDmIdFromRequest(req);
  const orderIdParam = String(req.params.id ?? '').trim();

  if (deliveryManId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }

  if (!orderIdParam || !/^\d+$/.test(orderIdParam)) {
    return res.status(400).json({ status: false, msg: 'Order id required' });
  }

  try {
    const dm = await prisma.delivery_men.findUnique({
      where: { id: BigInt(deliveryManId) },
    });
    if (!dm) {
      return res.status(404).json({ status: false, msg: 'Delivery man not found' });
    }

    const order = await prisma.orders.findUnique({
      where: { id: BigInt(orderIdParam) },
    });

    if (!order || order.order_type === 'pos') {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    const canView = await deliveryManCanViewOrder(dm, order);
    if (!canView) {
      return res.status(403).json({ 
        status: false, msg: 'You cannot view this order' });
    }

    const data = await buildDeliveryManOrderDetail(order, dm);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Description Unassigned orders in the driver's zone (order request pool)
 * @Route GET /api/delivery-man/orders/latest
 * @Access Private (Delivery Man)
 */
export const getLatestOrders = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = requireDmIdFromRequest(req);
  if (deliveryManId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }

  try {
    const dm = await prisma.delivery_men.findUnique({
      where: { id: BigInt(deliveryManId) },
    });

    if (!dm) {
      return res.status(404).json({ status: false, msg: 'Delivery man not found' });
    }

    const { getActiveWeeklyTargetRestriction } = await import(
      '../../utils/deliveryman/weeklyTarget/restrictions'
    );
    if (await getActiveWeeklyTargetRestriction(deliveryManId)) {
      return res.status(200).json({ status: true, msg: 'Success', data: [] });
    }

    const restaurantIds = await getEligibleRestaurantIdsForDm(dm);
    const zoneId = dm.zone_id != null ? Number(dm.zone_id) : NaN;
    if (
      restaurantIds.length === 0 &&
      (dm.type !== 'zone_wise' || !Number.isFinite(zoneId))
    ) {
      return res.status(200).json({ status: true, msg: 'Success', data: [] });
    }

    const orderConfirmationModel =
      (await getBusinessSetting('order_confirmation_model')) ??
      process.env.ORDER_CONFIRMATION_MODEL ??
      'restaurant';

    const statusFilter = buildLatestOrderStatusFilter(dm.type, orderConfirmationModel);
    const dmVehicleId = dm.vehicle_id != null ? Number(dm.vehicle_id) : null;
    const areaFilter = buildLatestOrdersAreaFilter(dm, restaurantIds);

    const ignoredOrderIds = await getIgnoredPoolOrderIdSet(deliveryManId);

    const candidates = await prisma.orders.findMany({
      where: {
        AND: [
          statusFilter,
          {
            delivery_man_id: null,
            order_type: 'delivery',
          },
          areaFilter,
        ],
      },
      orderBy: [{ schedule_at: 'desc' }, { id: 'desc' }],
      take: 100,
    });

    const filtered = candidates.filter(
      (order) =>
        !ignoredOrderIds.has(order.id.toString()) &&
        passesDriverPoolSchedulePolicy(order) &&
        passesVehicleFilter(order, dmVehicleId, dm.type) &&
        passesNotDigitalPending(order)
    );

    const data = await mapOrdersForDeliveryManList(filtered);
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Description Accept an order from the broadcast pool
 * @Route PUT /api/delivery-man/orders/:id/accept
 * @Access Private (Delivery Man)
 */
export const acceptOrder = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = requireDmIdFromRequest(req);
  const order_id = req.params.id;

  if (deliveryManId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }

  try {
    const dm = await prisma.delivery_men.findUnique({
      where: { id: BigInt(deliveryManId) },
    });
    if (!dm) {
      return res.status(404).json({ status: false, msg: 'Delivery man not found' });
    }

    const maxOrders = await getDmMaximumConcurrentOrders();
    let activeAssigned = await countDmConcurrentAssignedOrders(deliveryManId);
    if (Number(dm.current_orders) !== activeAssigned) {
      activeAssigned = await syncDmCurrentOrdersCount(deliveryManId);
    }
    if (activeAssigned >= maxOrders) {
      return res.status(405).json({
        status: false,
        msg: `You can accept at most ${maxOrders} orders at a time. Finish or cancel a trip before accepting another.`,
        data: { max_concurrent_orders: maxOrders, active_assigned_orders: activeAssigned },
      });
    }

    const order = await prisma.orders.findUnique({
      where: { id: BigInt(order_id as string) },
    });

    if (!order || order.order_type === 'pos') {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    if (order.delivery_man_id != null) {
      return res.status(404).json({ status: false, msg: 'Order cannot be accepted' });
    }

    const restaurantIds = await getEligibleRestaurantIdsForDm(dm);
    const inRestaurantList = restaurantIds.includes(Number(order.restaurant_id));
    const zoneMatch =
      dm.type === 'zone_wise' &&
      dm.zone_id != null &&
      order.zone_id != null &&
      Number(order.zone_id) === Number(dm.zone_id);
    if (!inRestaurantList && !zoneMatch) {
      return res.status(403).json({ status: false, msg: 'Order is outside your delivery area' });
    }

    if (order.payment_method === 'cash_on_delivery') {
      const maxCashRaw = await getBusinessSetting('dm_max_cash_in_hand');
      const maxCash = maxCashRaw ? Number(maxCashRaw) : 0;
      if (maxCash > 0) {
        const wallet = await prisma.delivery_man_wallets.findFirst({
          where: { delivery_man_id: deliveryManId },
        });
        const collected = wallet ? Number(wallet.collected_cash) : 0;
        const orderAmount = Number(order.order_amount) - Number(order.partially_paid_amount || 0);
        if (collected + orderAmount >= maxCash) {
          return res.status(203).json({
            status: false,
            msg: 'Delivery man max cash in hand exceeds',
          });
        }
      }
    }

    const nextStatus =
      order.order_status === 'pending' || order.order_status === 'confirmed'
        ? 'accepted'
        : order.order_status;

    const { assertCourierNotWeeklyTargetLocked, WeeklyTargetLockedError } = await import(
      '../../utils/deliveryman/weeklyTarget/restrictions'
    ).then(async (m) => ({
      assertCourierNotWeeklyTargetLocked: m.assertCourierNotWeeklyTargetLocked,
      WeeklyTargetLockedError: (await import('../../utils/deliveryman/weeklyTarget/errors'))
        .WeeklyTargetLockedError,
    }));

    try {
      await assertCourierNotWeeklyTargetLocked(deliveryManId);
    } catch (e) {
      if (e instanceof WeeklyTargetLockedError) {
        const { weeklyTargetLockedHttpBody } = await import(
          '../../utils/deliveryman/weeklyTarget/errors'
        );
        return res.status(403).json(weeklyTargetLockedHttpBody());
      }
      throw e;
    }

    const updatedOrder = await prisma.$transaction(async (tx) => {
      await lockOrderForStatusChange(tx, order, nextStatus);
      await assertCourierNotWeeklyTargetLocked(deliveryManId, tx);

      const inFlight = await tx.orders.count({
        where: {
          delivery_man_id: deliveryManId,
          order_status: { in: [...DM_CONCURRENT_ORDER_STATUSES] },
          order_type: { not: 'pos' },
        },
      });
      if (inFlight >= maxOrders) {
        throw new Error('DM_MAX_CONCURRENT_ORDERS');
      }

      const updated = await tx.orders.update({
        where: { id: BigInt(order_id as string) },
        data: {
          delivery_man_id: deliveryManId,
          order_status: nextStatus,
          accepted: new Date(),
          updated_at: new Date(),
        },
      });

      await tx.delivery_men.update({
        where: { id: BigInt(deliveryManId) },
        data: {
          assigned_order_count: { increment: 1 },
          updated_at: new Date(),
        },
      });
      await syncDmCurrentOrdersCount(deliveryManId, tx);

      return updated;
    }, ORDER_SETTLEMENT_TX_OPTIONS);

    emitOrderStatusRealtime(updatedOrder);

    return res.status(200).json({
      status: true,
      msg: 'Order accepted successfully',
      data: { id: updatedOrder.id.toString(), order_status: updatedOrder.order_status },
    });
  } catch (e: unknown) {
    if (e instanceof OrderStatusConflictError) {
      return res.status(e.statusCode).json({ status: false, msg: e.message });
    }
    if (e instanceof Error && e.message === 'DM_MAX_CONCURRENT_ORDERS') {
      const maxOrders = await getDmMaximumConcurrentOrders();
      return res.status(405).json({
        status: false,
        msg: `You can accept at most ${maxOrders} orders at a time. Finish or cancel a trip before accepting another.`,
        data: { max_concurrent_orders: maxOrders },
      });
    }
    const msg = e instanceof Error ? e.message : 'Request failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Description Update order status (picked_up, delivered, etc.)
 * @Route PUT /api/delivery-man/orders/:id/status
 * @Access Private (Delivery Man)
 */
export const updateOrderStatus = async (req: Request, res: Response): Promise<any> => {
  const deliveryManId = requireDmIdFromRequest(req);
  const order_id = req.params.id;

  if (deliveryManId == null) {
    return res.status(401).json({ status: false, msg: 'Unauthorized' });
  }

  const validated = dmUpdateOrderStatusSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({
      status: false,
      msg: validated.error.details.map((d) => d.message).join(','),
    });
  }

  const { status, reason } = validated.value as { status: string; reason?: string };

  try {
    const order = await prisma.orders.findUnique({
      where: { id: BigInt(order_id as string) },
    });

    if (!order) {
      return res.status(404).json({ status: false, msg: 'Order not found' });
    }

    const isAssigned = order.delivery_man_id?.toString() === String(deliveryManId);

    if (!isAssigned) {
      if (status === 'canceled' || status === 'ignore' || status === 'ignored') {
        const dm = await prisma.delivery_men.findUnique({
          where: { id: BigInt(deliveryManId) },
        });
        if (!dm) {
          return res.status(404).json({ status: false, msg: 'Delivery man not found', message: 'Delivery man not found' });
        }
        if (order.delivery_man_id == null && order.order_type === 'delivery') {
          await recordDeliveryManIgnoredPoolOrder(deliveryManId, order.id);
        }
        return res.status(200).json({
          status: true,
          msg: 'Order request ignored',
          message: 'Status updated',
          data: { id: order.id.toString(), order_status: order.order_status },
        });
      }
      return res.status(403).json({ status: false, msg: 'You are not assigned to this order', message: 'You are not assigned to this order' });
    }

    if (status === 'ignore' || status === 'ignored') {
      if (order.delivery_man_id == null && order.order_type === 'delivery') {
        await recordDeliveryManIgnoredPoolOrder(deliveryManId, order.id);
      }
      return res.status(200).json({
        status: true,
        msg: 'Order request ignored',
        message: 'Status updated',
        data: { id: order.id.toString(), order_status: order.order_status },
      });
    }

    if (status === 'picked_up') {
      // Driver cannot pick up order before kitchen prepares it (processing or handover)
      if (order.order_status !== 'handover' && order.order_status !== 'processing') {
        return res.status(403).json({
          status: false,
          msg: 'Order has not been prepared or handed over by the restaurant yet',
        });
      }
    }

    if (status === 'delivered') {
      if (order.order_type === 'delivery' && order.picked_up == null) {
        return res.status(403).json({
          status: false,
          msg: 'Mark the order as picked up before delivery',
        });
      }
      if (order.order_type === 'delivery' && order.order_status !== 'picked_up') {
        return res.status(403).json({
          status: false,
          msg: 'Order must be picked up before it can be delivered',
        });
      }
    }

    if (status === 'canceled') {
      const allowCancel = await getBusinessSetting('canceled_by_deliveryman');
      if (allowCancel !== '1') {
        return res.status(403).json({ status: false, msg: 'You cannot cancel this order' });
      }
      if (order.confirmed) {
        return res.status(403).json({
          status: false,
          msg: 'Order cannot be canceled after confirmation',
        });
      }
    }

    const now = new Date();
    const updateData: Record<string, unknown> = {
      order_status: status,
      updated_at: now,
    };

    if (status === 'confirmed') updateData.confirmed = now;
    if (status === 'handover') updateData.handover = now;
    if (status === 'picked_up') updateData.picked_up = now;
    if (status === 'delivered') {
      if (order.delivered == null) updateData.delivered = now;
      updateData.payment_status = 'paid';
    }
    if (status === 'canceled') {
      updateData.canceled = now;
      updateData.canceled_by = 'deliveryman';
      updateData.cancellation_reason = reason ?? null;
      updateData.delivery_man_id = null;
    }

    // Re-marking a delivered order must not count the delivery twice.
    const firstDelivery = order.delivered == null;

    const updatedOrder = await prisma.$transaction(async (tx) => {
      await lockOrderForStatusChange(tx, order, status);
      if (status === 'delivered') {
        const settled = await createOrderTransactionIfNeeded(tx, BigInt(order_id as string));
        if (!settled) {
          throw new OrderSettlementError();
        }
      }

      const updated = await tx.orders.update({
        where: { id: BigInt(order_id as string) },
        data: updateData,
      });

      if (status === 'canceled') await refundCanceledOrderToWallet(tx, updated);

      if (status === 'delivered' && firstDelivery) {
        const { creditWeeklyDeliveryIfEligible } = await import(
          '../../utils/deliveryman/weeklyTarget/credits'
        );
        await creditWeeklyDeliveryIfEligible(tx, updated);
        const { creditMonthlyDeliveryIfEligible } = await import(
          '../../utils/deliveryman/monthlyLeaderboard/credits'
        );
        await creditMonthlyDeliveryIfEligible(tx, updated);
      }

      if (status === 'delivered' && firstDelivery) {
        await tx.restaurants.update({
          where: { id: BigInt(Number(updated.restaurant_id)) },
          data: { order_count: { increment: 1 }, updated_at: now },
        });
        await creditReferrerOnFirstDeliveredOrder(tx, updated);
        await incrementCustomerOrderCountOnDeliver(tx, updated.user_id, updated.is_guest);
      }

      if (status === 'delivered' || status === 'canceled') {
        await syncDmCurrentOrdersCount(deliveryManId, tx);
        if (status === 'delivered' && firstDelivery) {
          await tx.delivery_men.update({
            where: { id: BigInt(deliveryManId) },
            data: { order_count: { increment: 1 }, updated_at: now },
          });
        }
      }

      return updated;
    }, ORDER_SETTLEMENT_TX_OPTIONS);

    emitOrderStatusRealtime(updatedOrder);
    void notifyPosOfOrderChange(updatedOrder, order.order_status);

    if (status === 'canceled') {
      const { triggerOrderCancellationWhatsappSafe } = await import(
        '../../utils/whatsapp/cancelledOrderWhatsapp'
      );
      triggerOrderCancellationWhatsappSafe(updatedOrder);
    }

    return res.status(200).json({
      status: true,
      msg: `Order status updated to ${status}`,
      data: {
        id: updatedOrder.id.toString(),
        order_status: updatedOrder.order_status,
      },
    });
  } catch (e: unknown) {
    if (e instanceof OrderStatusConflictError) {
      return res.status(e.statusCode).json({ status: false, msg: e.message });
    }
    if (e instanceof OrderSettlementError) {
      return res.status(406).json({
        status: false,
        msg: 'Failed to create order transaction',
      });
    }
    console.error('[deliveryman] order status update failed', order_id, e);
    const msg = 'Could not update the order status. Please refresh and try again.';
    return res.status(500).json({ status: false, msg, message: msg });
  }
};
