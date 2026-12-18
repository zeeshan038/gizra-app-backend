import type { Server } from 'socket.io';
import { authenticateSocketToken, canAccessConversation, canAccessOrder } from './auth';
import { ClientEvents, SocketEvents } from '../types/sockets/realtime';
import type { SocketActor } from '../types/sockets/auth';
import type {
  ConversationSubscribeAck,
  ConversationSubscribePayload,
  OrderSubscribeAck,
  OrderSubscribePayload,
  RestaurantSubscribeAck,
  RestaurantSubscribePayload,
  SessionReadyPayload,
} from '../types/sockets/realtime';
import {
  adminNotificationsRoom,
  conversationRoom,
  deliveryManRoom,
  fcmTopicRoom,
  orderRoom,
  restaurantAvailabilityRoom,
  restaurantRoom,
  userRoom,
  vendorRoom,
} from './rooms';
import prisma from '../config/database';

function joinDefaultRooms(socket: { join: (room: string) => void }, actor: SocketActor): void {
  if (actor.role === 'vendor') {
    socket.join(restaurantRoom(actor.restaurantId));
    socket.join(restaurantAvailabilityRoom(actor.restaurantId));
    socket.join(vendorRoom(actor.vendorId));
  } else if (actor.role === 'customer') {
    socket.join(userRoom(actor.userId));
  } else if (actor.role === 'delivery_man') {
    socket.join(deliveryManRoom(actor.deliveryManId));
    for (const topic of actor.subscribeTopics) {
      socket.join(fcmTopicRoom(topic));
    }
  } else if (actor.role === 'admin') {
    socket.join(adminNotificationsRoom());
  }
}

export function registerSocketHandlers(io: Server): void {
  io.use(async (socket, next) => {
    const token =
      (socket.handshake.auth?.token as string | undefined) ||
      (socket.handshake.query?.token as string | undefined);

    const actor = await authenticateSocketToken(token ?? '');
    if (!actor) {
      next(new Error('Unauthorized'));
      return;
    }
    (socket.data as { actor?: SocketActor }).actor = actor;
    next();
  });

  io.on('connection', (socket) => {
    const actor = (socket.data as { actor: SocketActor }).actor;
    joinDefaultRooms(socket, actor);

    const sessionReady: SessionReadyPayload = {
      role: actor.role,
      restaurant_id: actor.role === 'vendor' ? actor.restaurantId : undefined,
      user_id: actor.role === 'customer' ? actor.userId : undefined,
      delivery_man_id: actor.role === 'delivery_man' ? actor.deliveryManId : undefined,
      admin_id: actor.role === 'admin' ? actor.adminId : undefined,
      is_guest: actor.role === 'customer' ? actor.isGuest === true : undefined,
    };
    socket.emit(SocketEvents.SESSION_READY, sessionReady);

    socket.on(
      ClientEvents.WATCH_ORDER,
      async (payload: OrderSubscribePayload, ack?: (res: OrderSubscribeAck) => void) => {
      const orderId = Number(payload?.order_id);
      if (!Number.isFinite(orderId) || orderId <= 0) {
        ack?.({ ok: false, msg: 'Invalid order_id' });
        return;
      }
      const allowed = await canAccessOrder(actor, orderId);
      if (!allowed) {
        ack?.({ ok: false, msg: 'Forbidden' });
        return;
      }
      socket.join(orderRoom(orderId));
      ack?.({ ok: true, order_id: String(orderId) });
    }
    );

    socket.on(ClientEvents.UNWATCH_ORDER, (payload: OrderSubscribePayload) => {
      const orderId = Number(payload?.order_id);
      if (Number.isFinite(orderId) && orderId > 0) {
        socket.leave(orderRoom(orderId));
      }
    });

    socket.on(
      ClientEvents.WATCH_CONVERSATION,
      async (payload: ConversationSubscribePayload, ack?: (res: ConversationSubscribeAck) => void) => {
        const conversationId = Number(payload?.conversation_id);
        if (!Number.isFinite(conversationId) || conversationId <= 0) {
          ack?.({ ok: false, msg: 'Invalid conversation_id' });
          return;
        }
        const allowed = await canAccessConversation(actor, conversationId);
        if (!allowed) {
          ack?.({ ok: false, msg: 'Forbidden' });
          return;
        }
        socket.join(conversationRoom(conversationId));
        ack?.({ ok: true, conversation_id: String(conversationId) });
      }
    );

    socket.on(ClientEvents.UNWATCH_CONVERSATION, (payload: ConversationSubscribePayload) => {
      const conversationId = Number(payload?.conversation_id);
      if (Number.isFinite(conversationId) && conversationId > 0) {
        socket.leave(conversationRoom(conversationId));
      }
    });

    socket.on(
      ClientEvents.WATCH_RESTAURANT,
      async (
        payload: RestaurantSubscribePayload,
        ack?: (res: RestaurantSubscribeAck) => void
      ) => {
        const restaurantId = Number(payload?.restaurant_id);
        if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
          ack?.({ ok: false, msg: 'Invalid restaurant_id' });
          return;
        }
        // Public marketplace status — any authenticated actor may watch an approved restaurant.
        const restaurant = await prisma.restaurants.findFirst({
          where: { id: BigInt(restaurantId), status: true },
          select: { id: true },
        });
        if (!restaurant) {
          ack?.({ ok: false, msg: 'Restaurant not found' });
          return;
        }
        socket.join(restaurantAvailabilityRoom(restaurantId));
        ack?.({ ok: true, restaurant_id: String(restaurantId) });
      }
    );

    socket.on(ClientEvents.UNWATCH_RESTAURANT, (payload: RestaurantSubscribePayload) => {
      const restaurantId = Number(payload?.restaurant_id);
      if (Number.isFinite(restaurantId) && restaurantId > 0) {
        socket.leave(restaurantAvailabilityRoom(restaurantId));
      }
    });
  });
}
