import { Request, Response } from 'express';
import prisma from '../../config/database';
import {
  adminCreateRestaurantSchema,
  adminDuplicateRestaurantSchema,
  adminRestaurantBulkExportSchema,
  adminRestaurantJoinQuerySchema,
  adminRestaurantListQuerySchema,
  adminRestaurantStatusSchema,
  adminUpdateRestaurantSchema,
} from '../../schemas/admin/Restaurant';
import { getAdminRestaurantDetail } from '../../utils/admin/restaurants/getAdminRestaurantDetail';
import { getRestaurantsAdminStats } from '../../utils/admin/restaurants/restaurantsAdminStats';
import {
  setAdminRestaurantStatus,
  updateAdminRestaurant,
} from '../../utils/admin/restaurants/updateAdminRestaurant';
import { createAdminRestaurant } from '../../utils/admin/restaurants/createAdminRestaurant';
import { duplicateAdminRestaurant } from '../../utils/admin/restaurants/duplicateAdminRestaurant';
import {
  bulkImportRestaurantsFromRows,
  parseImportWorkbook,
} from '../../utils/admin/restaurants/bulkImportRestaurants';
import {
  buildBulkExportRows,
  rowsToXlsxBuffer,
} from '../../utils/admin/restaurants/bulkExportRestaurants';
import { listRestaurantsAdmin } from '../../utils/admin/restaurants/listRestaurantsAdmin';
import {
  computePosPresenceStatus,
  listPosTerminalsForRestaurantAdmin,
} from '../../utils/pos/terminal/presence';

function parseListQuery(req: Request) {
  const raw = {
    search: req.query.search,
    zone_id: req.query.zone_id === 'all' ? 'all' : Number(req.query.zone_id),
    cuisine_id: req.query.cuisine_id === 'all' ? 'all' : Number(req.query.cuisine_id),
    type: req.query.type ?? 'all',
    restaurant_model: req.query.restaurant_model ?? 'all',
    active_only: req.query.active_only ?? '1',
    assignment_picker: req.query.assignment_picker === '1' ? '1' : undefined,
    page: Number(req.query.page) || 1,
    limit: Number(req.query.limit) || 15,
  };
  if (Number.isNaN(raw.zone_id as number)) raw.zone_id = 'all';
  if (Number.isNaN(raw.cuisine_id as number)) raw.cuisine_id = 'all';
  return raw;
}

/**
 * @Route GET /api/admin/restaurants/list
 */
export const listAdminRestaurants = async (req: Request, res: Response): Promise<any> => {
  const validated = adminRestaurantListQuerySchema.validate(parseListQuery(req), {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const result = await listRestaurantsAdmin({
      ...validated.value,
      vendorApprovedOnly: true,
    });
    return res.status(200).json({ status: true, msg: 'Success', data: result });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'List failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/restaurants/join-requests
 */
export const listAdminRestaurantJoinRequests = async (req: Request, res: Response): Promise<any> => {
  const parsed = parseListQuery(req);
  const validated = adminRestaurantJoinQuerySchema.validate(
    {
      tab: req.query.tab ?? 'pending',
      search: parsed.search,
      zone_id: parsed.zone_id,
      type: parsed.type,
      restaurant_model: parsed.restaurant_model,
      page: parsed.page,
      limit: parsed.limit,
    },
    { stripUnknown: true }
  );
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const tab = validated.value.tab ?? 'pending';
    const result = await listRestaurantsAdmin({
      search: validated.value.search,
      zone_id: validated.value.zone_id,
      type: validated.value.type,
      restaurant_model: validated.value.restaurant_model,
      active_only: '0',
      page: validated.value.page,
      limit: validated.value.limit,
      vendorPendingOnly: tab === 'pending',
      vendorDeniedOnly: tab === 'denied',
    });
    return res.status(200).json({ status: true, msg: 'Success', data: result });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'List failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/restaurants/stats
 */
export const getAdminRestaurantStats = async (req: Request, res: Response): Promise<any> => {
  const validated = adminRestaurantListQuerySchema.validate(parseListQuery(req), {
    stripUnknown: true,
  });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const stats = await getRestaurantsAdminStats({
      ...validated.value,
      vendorApprovedOnly: true,
    });
    return res.status(200).json({ status: true, msg: 'Success', data: stats });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Stats failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/restaurants/:id/pos-terminals
 */
export const getAdminRestaurantPosTerminals = async (
  req: Request,
  res: Response
): Promise<any> => {
  const restaurantId = Number(req.params.id);
  if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }
  try {
    const detail = await listPosTerminalsForRestaurantAdmin(restaurantId);
    if (!detail) {
      return res.status(404).json({ status: false, msg: 'Restaurant not found' });
    }
    const agg =
      detail.terminals.length > 0
        ? {
            terminal_count: detail.terminals.length,
            online_terminal_count: detail.terminals.filter((t) => t.online).length,
            last_seen_at: detail.terminals.reduce<Date | null>((max, t) => {
              if (!t.last_seen_at) return max;
              if (!max || t.last_seen_at > max) return t.last_seen_at;
              return max;
            }, null),
            last_ack_at: detail.terminals.reduce<Date | null>((max, t) => {
              if (!t.last_ack_at) return max;
              if (!max || t.last_ack_at > max) return t.last_ack_at;
              return max;
            }, null),
          }
        : undefined;
    const pos_status = computePosPresenceStatus(detail.pos_system, agg);
    return res.status(200).json({
      status: true,
      data: {
        restaurant_id: restaurantId,
        pos_system: detail.pos_system,
        pos_status,
        pos_last_seen_at: agg?.last_seen_at?.toISOString() ?? null,
        pos_last_ack_at: agg?.last_ack_at?.toISOString() ?? null,
        pos_terminal_count: agg?.terminal_count ?? 0,
        pos_online_terminal_count: agg?.online_terminal_count ?? 0,
        terminals: detail.terminals.map((t) => ({
          id: t.id,
          terminal_id: t.terminal_id,
          vendor_id: Number(t.vendor_id),
          app_version: t.app_version,
          online: t.online,
          last_seen_at: t.last_seen_at?.toISOString() ?? null,
          last_ack_at: t.last_ack_at?.toISOString() ?? null,
          created_at: t.created_at.toISOString(),
          updated_at: t.updated_at.toISOString(),
        })),
      },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Load failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/restaurants/:id
 */
export const getAdminRestaurant = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }
  try {
    const data = await getAdminRestaurantDetail(id);
    if (!data) {
      return res.status(404).json({ status: false, msg: 'Restaurant not found' });
    }
    return res.status(200).json({ status: true, msg: 'Success', data });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route PATCH /api/admin/restaurants/:id
 */
export const patchAdminRestaurant = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }
  const validated = adminUpdateRestaurantSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await updateAdminRestaurant(id, validated.value);
    return res.status(200).json({
      status: true,
      msg: 'Restaurant updated successfully',
      data,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Update failed';
    return res.status(400).json({ status: false, msg });
  }
};

/**
 * @Route PATCH /api/admin/restaurants/:id/status
 */
export const patchAdminRestaurantStatus = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }
  const validated = adminRestaurantStatusSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await setAdminRestaurantStatus(id, validated.value.status);
    return res.status(200).json({
      status: true,
      msg: 'Restaurant status updated',
      data,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Status update failed';
    return res.status(400).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/restaurants/cuisines
 */
export const listAdminRestaurantCuisines = async (_req: Request, res: Response): Promise<any> => {
  try {
    const cuisines = await prisma.cuisines.findMany({
      where: { status: true },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });
    return res.status(200).json({
      status: true,
      msg: 'Success',
      data: cuisines.map((c) => ({ id: Number(c.id), name: c.name })),
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route POST /api/admin/restaurants/create
 */
export const createAdminRestaurantHandler = async (req: Request, res: Response): Promise<any> => {
  const validated = adminCreateRestaurantSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await createAdminRestaurant(validated.value);
    return res.status(201).json({
      status: true,
      msg: 'Restaurant added successfully',
      data,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Create failed';
    return res.status(400).json({ status: false, msg });
  }
};

/**
 * @Description Duplicate restaurant with full menu into a new vendor account (new branch).
 * @Route POST /api/admin/restaurants/:id/duplicate
 * @Access Private (Admin)
 */
export const duplicateAdminRestaurantHandler = async (req: Request, res: Response): Promise<any> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ status: false, msg: 'Invalid restaurant id' });
  }
  const validated = adminDuplicateRestaurantSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const data = await duplicateAdminRestaurant(id, validated.value);
    return res.status(201).json({
      status: true,
      msg: 'Restaurant duplicated successfully',
      data,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Duplicate failed';
    const status = msg === 'Restaurant not found' ? 404 : 400;
    return res.status(status).json({ status: false, msg });
  }
};

/**
 * @Route POST /api/admin/restaurants/bulk-import
 */
export const bulkImportAdminRestaurants = async (req: Request, res: Response): Promise<any> => {
  const file = req.file;
  if (!file) {
    return res.status(400).json({ status: false, msg: 'upload_excel file is required' });
  }
  const uploadType = String(req.body.upload_type ?? 'import') as 'import' | 'update';
  if (uploadType !== 'import' && uploadType !== 'update') {
    return res.status(400).json({ status: false, msg: 'Invalid upload_type' });
  }
  try {
    const rows = parseImportWorkbook(file.buffer);
    const result = await bulkImportRestaurantsFromRows(rows, uploadType);
    return res.status(200).json({
      status: true,
      msg: `Imported ${result.imported} restaurant(s) successfully`,
      data: result,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Import failed';
    return res.status(400).json({ status: false, msg });
  }
};

/**
 * @Route POST /api/admin/restaurants/bulk-export
 */
export const bulkExportAdminRestaurants = async (req: Request, res: Response): Promise<any> => {
  const validated = adminRestaurantBulkExportSchema.validate(req.body, { stripUnknown: true });
  if (validated.error) {
    return res.status(400).json({ status: false, msg: validated.error.details[0]?.message });
  }
  try {
    const rows = await buildBulkExportRows(validated.value);
    const buffer = rowsToXlsxBuffer(rows);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="Restaurants.xlsx"');
    return res.send(buffer);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Export failed';
    return res.status(500).json({ status: false, msg });
  }
};

/**
 * @Route GET /api/admin/restaurants/bulk-import/template
 */
export const downloadBulkImportTemplate = async (req: Request, res: Response): Promise<any> => {
  const withData = String(req.query.with_data ?? '0') === '1';
  try {
    const rows = withData ? await buildBulkExportRows({ type: 'all' }) : [];
    const buffer = rowsToXlsxBuffer(rows);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${withData ? 'restaurants_bulk_format' : 'restaurants_bulk_format_nodata'}.xlsx"`
    );
    return res.send(buffer);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Template failed';
    return res.status(500).json({ status: false, msg });
  }
};
