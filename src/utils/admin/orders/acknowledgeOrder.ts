import prisma from '../../../config/database';
import { notPosWhere } from '../../vendor/order/query';

/** Marks one order seen by admin (stops new-order alert for this order). */
export async function acknowledgeAdminOrder(orderId: number): Promise<{ ok: true } | { ok: false; msg: string }> {
  if (!Number.isFinite(orderId) || orderId <= 0) {
    return { ok: false, msg: 'Invalid order id' };
  }

  const updated = await prisma.orders.updateMany({
    where: {
      id: BigInt(orderId),
      ...notPosWhere,
      is_manual_dispatch: false,
    },
    data: { checked: true, updated_at: new Date() },
  });

  if (updated.count === 0) {
    const exists = await prisma.orders.findUnique({
      where: { id: BigInt(orderId) },
      select: { id: true },
    });
    if (!exists) return { ok: false, msg: 'Order not found' };
  }

  return { ok: true };
}