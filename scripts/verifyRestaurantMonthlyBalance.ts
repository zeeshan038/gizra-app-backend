/**
 * Read-only reconciliation for one restaurant/month against monthly balance report SQL.
 *
 * Usage:
 *   npx ts-node scripts/verifyRestaurantMonthlyBalance.ts --restaurant "HaTabun" --month 2024-11
 *   npx ts-node scripts/verifyRestaurantMonthlyBalance.ts --restaurant-id 42 --from 2024-11-01 --to 2024-11-30
 */
import dotenv from 'dotenv';
import path from 'path';
import prisma from '../src/config/database';
import { createdAtRange } from '../src/utils/admin/reports/reportQuery';
import {
  aggregateRestaurantTransactions,
  summarizeRestaurantTransactions,
} from '../src/utils/admin/reports/reportManagementUtils';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

function parseArgs() {
  const args = process.argv.slice(2);
  let restaurantId: number | undefined;
  let restaurantName: string | undefined;
  let month: string | undefined;
  let from: string | undefined;
  let to: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--restaurant-id' && args[i + 1]) restaurantId = Number(args[++i]);
    else if (a === '--restaurant' && args[i + 1]) restaurantName = args[++i];
    else if (a === '--month' && args[i + 1]) month = args[++i];
    else if (a === '--from' && args[i + 1]) from = args[++i];
    else if (a === '--to' && args[i + 1]) to = args[++i];
  }

  if (month && !from && !to) {
    const [y, m] = month.split('-').map(Number);
    if (!y || !m) throw new Error('Invalid --month, use YYYY-MM');
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    from = `${y}-${String(m).padStart(2, '0')}-01`;
    to = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }

  if (!from || !to) {
    throw new Error('Provide --month YYYY-MM or both --from and --to');
  }
  if (!restaurantId && !restaurantName) {
    throw new Error('Provide --restaurant-id or --restaurant name search');
  }

  return { restaurantId, restaurantName, from, to };
}

async function main() {
  const { restaurantId, restaurantName, from, to } = parseArgs();

  let rid = restaurantId;
  if (!rid && restaurantName) {
    const matches = await prisma.restaurants.findMany({
      where: { name: { contains: restaurantName, mode: 'insensitive' } },
      select: { id: true, name: true },
      take: 10,
    });
    if (matches.length === 0) {
      console.error(`No restaurant matching "${restaurantName}"`);
      process.exit(1);
    }
    if (matches.length > 1) {
      console.log('Multiple matches — pick --restaurant-id:');
      for (const m of matches) console.log(`  ${m.id}  ${m.name}`);
      process.exit(1);
    }
    rid = Number(matches[0].id);
    console.log(`Restaurant: ${matches[0].name} (id=${rid})`);
  }

  const range = createdAtRange(from, to);
  const [row] = await aggregateRestaurantTransactions([rid!], range);
  const summaryOne = await summarizeRestaurantTransactions([rid!], range);

  const foodSubtotals = await prisma.$queryRaw<
    {
      marketplace_orders: number;
      marketplace_food_subtotal: number;
      manual_orders: number;
      manual_food_subtotal: number;
    }[]
  >`
    SELECT
      COUNT(*) FILTER (
        WHERE o.is_manual_dispatch IS NOT TRUE AND LOWER(ot.received_by) = 'admin'
      )::int AS marketplace_orders,
      COALESCE(SUM(
        o.order_amount::numeric
        - COALESCE(o.additional_charge, 0)
        - COALESCE(o.extra_packaging_amount, 0)
        - COALESCE(o.delivery_charge, 0)
        - COALESCE(o.total_tax_amount, 0)
        - COALESCE(o.dm_tips, 0)
        + COALESCE(o.coupon_discount_amount, 0)
        + COALESCE(o.restaurant_discount_amount, 0)
        + COALESCE(o.ref_bonus_amount, 0)
      ) FILTER (
        WHERE o.is_manual_dispatch IS NOT TRUE AND LOWER(ot.received_by) = 'admin'
      ), 0)::double precision AS marketplace_food_subtotal,
      COUNT(*) FILTER (
        WHERE o.is_manual_dispatch = true AND LOWER(ot.received_by) = 'restaurant'
      )::int AS manual_orders,
      COALESCE(SUM(
        o.order_amount::numeric
        - COALESCE(o.additional_charge, 0)
        - COALESCE(o.extra_packaging_amount, 0)
        - COALESCE(o.delivery_charge, 0)
        - COALESCE(o.total_tax_amount, 0)
        - COALESCE(o.dm_tips, 0)
        + COALESCE(o.coupon_discount_amount, 0)
        + COALESCE(o.restaurant_discount_amount, 0)
        + COALESCE(o.ref_bonus_amount, 0)
      ) FILTER (
        WHERE o.is_manual_dispatch = true AND LOWER(ot.received_by) = 'restaurant'
      ), 0)::double precision AS manual_food_subtotal
    FROM order_transactions ot
    INNER JOIN orders o ON o.id = ot.order_id
    WHERE o.restaurant_id = ${rid}
      AND (ot.status IS NULL OR ot.status NOT IN (
        'refunded_with_delivery_charge',
        'refunded_without_delivery_charge'
      ))
      AND ot.created_at >= ${range?.gte ?? new Date(0)}
      AND ot.created_at <= ${range?.lte ?? new Date()}
  `;

  const unresolvedRows = await prisma.$queryRaw<
    { order_id: string; received_by: string; is_manual_dispatch: boolean }[]
  >`
    SELECT
      ot.order_id::text AS order_id,
      ot.received_by,
      o.is_manual_dispatch
    FROM order_transactions ot
    INNER JOIN orders o ON o.id = ot.order_id
    WHERE o.restaurant_id = ${rid}
      AND (ot.status IS NULL OR ot.status NOT IN (
        'refunded_with_delivery_charge',
        'refunded_without_delivery_charge'
      ))
      AND ot.created_at >= ${range?.gte ?? new Date(0)}
      AND ot.created_at <= ${range?.lte ?? new Date()}
      AND NOT (
        (o.is_manual_dispatch IS NOT TRUE AND LOWER(ot.received_by) = 'admin')
        OR (o.is_manual_dispatch = true AND LOWER(ot.received_by) = 'restaurant')
      )
    ORDER BY ot.order_id
  `;

  const out = {
    period: { from, to },
    restaurant_id: rid,
    row_level: row ?? null,
    summary_match: {
      net_balance: summaryOne.net_balance,
      marketplace_credit: summaryOne.marketplace_credit,
      manual_dispatch_debit: summaryOne.manual_dispatch_debit,
      unresolved_settlement_order_count: summaryOne.unresolved_settlement_order_count,
    },
    summary_equals_row:
      row != null &&
      Math.abs(summaryOne.net_balance - row.net_balance) < 0.02 &&
      summaryOne.marketplace_order_count === row.marketplace_order_count &&
      summaryOne.manual_dispatch_order_count === row.manual_dispatch_order_count,
    unresolved_orders: unresolvedRows,
    food_subtotals: foodSubtotals[0] ?? null,
  };

  console.log(JSON.stringify(out, null, 2));

  if (row && Math.abs(row.net_balance - summaryOne.net_balance) > 0.02) {
    console.error('Summary and row aggregation mismatch.');
    process.exit(1);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());