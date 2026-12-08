import prisma from '../../../config/database';
import type { AppFeedbackRow } from '../../consumer/appFeedbackService';
import { LOW_RATING_THRESHOLD } from '../../consumer/appFeedbackService';

function mapRow(row: {
  id: bigint;
  user_id: bigint;
  rating: number;
  comment: string | null;
  platform: string;
  app_version: string | null;
  status: string;
  resolved_at: Date | null;
  resolved_by: bigint | null;
  created_at: Date;
  updated_at: Date;
}): AppFeedbackRow {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    rating: row.rating,
    comment: row.comment,
    platform: row.platform,
    app_version: row.app_version,
    status: row.status,
    resolved_at: row.resolved_at?.toISOString() ?? null,
    resolved_by: row.resolved_by !== null ? Number(row.resolved_by) : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export type ListAppFeedbackParams = {
  page?: number;
  limit?: number;
  rating?: number;
  rating_lte?: number;
  platform?: string;
  status?: string;
  date_from?: string;
  date_to?: string;
};

export async function listAppFeedback(params: ListAppFeedbackParams): Promise<{
  data: AppFeedbackRow[];
  total: number;
  page: number;
  limit: number;
}> {
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const skip = (page - 1) * limit;

  const where: Record<string, unknown> = {};

  if (params.rating != null) {
    where['rating'] = params.rating;
  } else if (params.rating_lte != null) {
    where['rating'] = { lte: params.rating_lte };
  }

  if (params.platform) where['platform'] = params.platform;
  if (params.status) where['status'] = params.status;

  if (params.date_from || params.date_to) {
    const createdAt: Record<string, Date> = {};
    if (params.date_from) createdAt['gte'] = new Date(params.date_from);
    if (params.date_to) createdAt['lte'] = new Date(params.date_to);
    where['created_at'] = createdAt;
  }

  const [rows, total] = await Promise.all([
    prisma.app_feedback.findMany({
      where,
      orderBy: { created_at: 'desc' },
      skip,
      take: limit,
    }),
    prisma.app_feedback.count({ where }),
  ]);

  return { data: rows.map(mapRow), total, page, limit };
}

export type AppFeedbackStats = {
  total: number;
  average_rating: number;
  distribution: Record<string, number>;
  unresolved_negative: number;
};

export async function getAppFeedbackStats(): Promise<AppFeedbackStats> {
  const [rows, unresolvedNegative] = await Promise.all([
    prisma.app_feedback.findMany({ select: { rating: true } }),
    prisma.app_feedback.count({
      where: { rating: { lte: LOW_RATING_THRESHOLD }, status: 'pending' },
    }),
  ]);

  const total = rows.length;
  const distribution: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  let sum = 0;

  for (const r of rows) {
    sum += r.rating;
    const key = String(r.rating);
    if (key in distribution) distribution[key]++;
  }

  return {
    total,
    average_rating: total > 0 ? Math.round((sum / total) * 100) / 100 : 0,
    distribution,
    unresolved_negative: unresolvedNegative,
  };
}

export async function updateFeedbackStatus(
  id: number,
  status: 'pending' | 'resolved',
  adminId: number
): Promise<AppFeedbackRow | null> {
  const existing = await prisma.app_feedback.findUnique({ where: { id: BigInt(id) } });
  if (!existing) return null;

  const row = await prisma.app_feedback.update({
    where: { id: BigInt(id) },
    data: {
      status,
      resolved_at: status === 'resolved' ? new Date() : null,
      resolved_by: status === 'resolved' ? BigInt(adminId) : null,
    },
  });
  return mapRow(row);
}

export async function getAppFeedbackAlert(): Promise<{
  enabled: boolean;
  unresolved_negative: number;
  play_sound: boolean;
  type: string;
}> {
  const count = await prisma.app_feedback.count({
    where: { rating: { lte: LOW_RATING_THRESHOLD }, status: 'pending' },
  });
  return {
    enabled: true,
    unresolved_negative: count,
    play_sound: count > 0,
    type: 'app_feedback',
  };
}
