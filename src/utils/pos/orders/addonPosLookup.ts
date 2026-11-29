import type { order_details } from '@prisma/client';
import prisma from '../../../config/database';
import { normalizeExternalPosId } from '../../vendor/catalog/foodAddonHelpers';

function collectAddonIdsFromOrderDetails(details: order_details[]): number[] {
  const ids = new Set<number>();
  for (const row of details) {
    if (row.add_ons == null || row.add_ons === '') continue;
    try {
      const parsed =
        typeof row.add_ons === 'string' ? JSON.parse(row.add_ons) : row.add_ons;
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed) {
        if (item && typeof item === 'object' && (item as { id?: unknown }).id != null) {
          const id = Number((item as { id: unknown }).id);
          if (Number.isFinite(id) && id > 0) ids.add(id);
        } else if (typeof item === 'number' && Number.isFinite(item) && item > 0) {
          ids.add(item);
        }
      }
    } catch {
      /* ignore malformed add_ons JSON */
    }
  }
  return [...ids];
}

/** Map Gizra add-on id → optional partner external_pos_id. */
export async function loadAddonPosLookupFromOrderDetails(
  details: order_details[]
): Promise<Map<number, string | null>> {
  const ids = collectAddonIdsFromOrderDetails(details);
  if (!ids.length) return new Map();

  const rows = await prisma.add_ons.findMany({
    where: { id: { in: ids.map((id) => BigInt(id)) } },
    select: { id: true, external_pos_id: true },
  });

  return new Map(
    rows.map((r) => [Number(r.id), normalizeExternalPosId(r.external_pos_id)])
  );
}
