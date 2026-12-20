import prisma from '../../config/database';

function zoneDecimals(zoneIds: number[]): number[] {
  return zoneIds.filter((z) => Number.isFinite(z)).map((z) => Number(z));
}

/**
 * Restaurant ids that serve the customer's selected zone(s): primary `zone_id` plus
 * optional `restaurant_zone` secondary assignments.
 */
export async function restaurantIdsInCustomerZones(zoneIds: number[]): Promise<number[]> {
  const zones = zoneDecimals(zoneIds);
  if (!zones.length) return [];

  const [primary, secondary] = await Promise.all([
    prisma.restaurants.findMany({
      where: { status: true, zone_id: { in: zones } },
      select: { id: true },
    }),
    prisma.restaurant_zone.findMany({
      where: { zone_id: { in: zones } },
      select: { restaurant_id: true },
    }),
  ]);

  const idSet = new Set<number>();
  for (const row of primary) {
    idSet.add(Number(row.id));
  }
  for (const row of secondary) {
    const rid = Number(row.restaurant_id);
    if (Number.isFinite(rid) && rid > 0) idSet.add(rid);
  }
  return [...idSet];
}