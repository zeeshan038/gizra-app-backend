import { SocketEvents } from '../types/sockets/realtime';
import { deliveryManRoom } from './rooms';
import { getSocketServer } from './publish';
import { WEEKLY_RESTRICTION_TYPE } from '../utils/deliveryman/weeklyTarget/constants';

export type DriverRestrictionChangedPayload = {
  restriction_type: string;
  active: boolean;
  code?: string;
};

export function publishDriverRestrictionChanged(
  deliveryManId: number,
  payload: DriverRestrictionChangedPayload
): void {
  const io = getSocketServer();
  if (!io) return;
  const room = deliveryManRoom(deliveryManId);
  io.to(room).emit(SocketEvents.DRIVER_RESTRICTION_CHANGED, {
    ...payload,
    code: payload.active ? 'COURIER_WEEKLY_TARGET_LOCKED' : undefined,
    restriction_type: payload.restriction_type ?? WEEKLY_RESTRICTION_TYPE,
  });
}