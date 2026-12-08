/** Server → client event names. */
export const SocketEvents = {
  SESSION_READY: 'session_ready',
  NEW_ORDER: 'new_order',
  ORDER_REQUEST: 'order_request',
  ORDER_STATUS_CHANGED: 'order_status_changed',
  CHAT_MESSAGE: 'chat_message',
  WITHDRAW_STATUS: 'withdraw_status',
  RESTAURANT_AVAILABILITY_CHANGED: 'restaurant_availability_changed',
} as const;

export type SocketServerEventName = (typeof SocketEvents)[keyof typeof SocketEvents];

/** Client → server event names. */
export const ClientEvents = {
  WATCH_ORDER: 'watch_order',
  UNWATCH_ORDER: 'unwatch_order',
  WATCH_CONVERSATION: 'watch_conversation',
  UNWATCH_CONVERSATION: 'unwatch_conversation',
  WATCH_RESTAURANT: 'watch_restaurant',
  UNWATCH_RESTAURANT: 'unwatch_restaurant',
} as const;

export type SocketClientEventName = (typeof ClientEvents)[keyof typeof ClientEvents];

export type OrderNewPayload = {
  order_id: string;
  restaurant_id: number;
  order_amount: number;
  order_type: string;
  payment_method: string | null;
  scheduled?: boolean;
  schedule_at?: string | null;
  /** true when fired by schedule prep reminder worker (not initial place). */
  reminder?: boolean;
  /** Dedup with FCM `data.event_id` — see docs/FLUTTER_POS_FCM.md */
  event_id?: string;
};

/** Driver pool — unassigned delivery job (refetch GET /delivery-man/orders/latest). */
export type OrderRequestPayload = {
  order_id: string;
  restaurant_id: number;
  order_amount: number;
  order_type: string;
  payment_method: string | null;
  order_status: string;
  zone_id: number | null;
  vehicle_id: number | null;
  is_manual_dispatch?: boolean;
  order_source?: string;
  order_source_label?: string;
  gizra_order_id?: string;
  restaurant_order_ref?: string | null;
  display_order_number?: string;
};

export type OrderUpdatedPayload = {
  order_id: string;
  restaurant_id: number;
  user_id: string | null;
  delivery_man_id: string | null;
  order_status: string;
  /** Customer-facing label. Vendor accept (`confirmed`) and cooking are both `Preparing`. */
  status_label: string;
  /** Sentence for the tracking screen and the push body. */
  message: string;
  /** 1–6 progress step for customer tracking UI (6 = completed). */
  tracking_step: number;
  order_amount: number;
  order_type: string;
  payment_method: string | null;
  updated_at: string;
  processing_time?: string | null;
  cooking_time_minutes?: number | null;
  processing_started_at?: string | null;
  cooking_ready_by?: string | null;
  cooking_minutes_remaining?: number | null;
};

export type SessionReadyPayload = {
  role: 'vendor' | 'customer' | 'delivery_man';
  restaurant_id?: number;
  user_id?: number;
  delivery_man_id?: number;
  is_guest?: boolean;
};

/** @deprecated use SessionReadyPayload */
export type SocketConnectedPayload = SessionReadyPayload;

export type OrderSubscribePayload = {
  order_id: string | number;
};

export type OrderSubscribeAck =
  | { ok: true; order_id: string }
  | { ok: false; msg: string };

export type ChatMessagePayload = {
  conversation_id: string;
  message: Record<string, unknown>;
  sender_type: string;
  receiver_type: string;
  receiver_user_info_id: number;
};

export type ConversationSubscribePayload = {
  conversation_id: string | number;
};

export type ConversationSubscribeAck =
  | { ok: true; conversation_id: string }
  | { ok: false; msg: string };

export type RestaurantSubscribePayload = {
  restaurant_id: string | number;
};

export type RestaurantSubscribeAck =
  | { ok: true; restaurant_id: string }
  | { ok: false; msg: string };

/** Public availability snapshot — HTTP APIs remain source of truth. */
export type RestaurantAvailabilityChangedPayload = {
  restaurant_id: number;
  status: 'OPEN' | 'CLOSES_SOON' | 'CLOSED' | 'OPENS_SOON';
  can_order: boolean;
  open: boolean;
  next_open_at: string | null;
  next_close_at: string | null;
  is_temporarily_closed: boolean;
  paused_until: string | null;
  pause_message: string | null;
  pause_type: 'EARLY_CLOSE' | 'PAUSE_30' | 'PAUSE_60' | null;
  updated_at: string;
};
