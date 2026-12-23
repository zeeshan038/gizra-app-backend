/**
 * Orders that HYP charged but that stayed `failed` after an earlier decline.
 *
 * Report (read-only):   ts-node scripts/repairPaidFailedOrders.ts
 * Reactivate one order: ts-node scripts/repairPaidFailedOrders.ts --apply --order=101933
 *
 * --apply sends the order to the restaurant through the fulfillment worker. Check first
 * that it was not re-ordered or refunded, and that the restaurant can still make it.
 */
import '../src/loadEnv';
import prisma from '../src/config/database';
import { ensureFulfillmentOutboxRow } from '../src/utils/payment/orderFulfillmentOutbox';

type Row = {
  order_id: string;
  payment_id: string;
  transaction_id: string | null;
  amount: number;
  user_id: string;
  restaurant_id: string;
  created_at: Date | null;
};

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const only = process.argv.find((a) => a.startsWith('--order='))?.split('=')[1];
  if (apply && !only) throw new Error('--apply requires --order=<id>');

  const rows = await prisma.$queryRaw<Row[]>`
    SELECT o.id::text AS order_id, pr.id::text AS payment_id, pr.transaction_id,
           pr.payment_amount::float AS amount, o.user_id::text AS user_id,
           o.restaurant_id::text AS restaurant_id, o.created_at
    FROM orders o
    INNER JOIN payment_requests pr
      ON pr.attribute = 'order' AND pr.attribute_id = o.id::text AND pr.is_paid = true
    WHERE o.order_status = 'failed' AND o.payment_status = 'paid'
    ORDER BY o.id DESC
  `;
  const selected = only ? rows.filter((r) => r.order_id === only) : rows;
  console.table(selected);
  if (!apply) return;
  if (!selected.length) throw new Error(`Order ${only} is not in a paid + failed state`);

  const updated = await prisma.$executeRaw`
    UPDATE orders
    SET order_status = 'pending', failed = NULL, checked = false, updated_at = NOW()
    WHERE id = ${BigInt(selected[0].order_id)}
      AND order_status = 'failed' AND payment_status = 'paid'
  `;
  if (updated) {
    await ensureFulfillmentOutboxRow(BigInt(selected[0].order_id), selected[0].payment_id.trim());
  }
  console.log(updated ? 'Reactivated; the fulfillment worker will dispatch it.' : 'No change.');
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
