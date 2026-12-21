export type SocketActor =
  | { role: 'vendor'; vendorId: number; restaurantId: number }
  | { role: 'customer'; userId: number; isGuest?: boolean }
  | { role: 'delivery_man'; deliveryManId: number; subscribeTopics: string[] }
  | { role: 'admin'; adminId: number };

export type SocketJwtPayload = {
  id?: string;
  _id?: string;
  role?: string;
  role_id?: string | number;
  restaurant_id?: string;
};
