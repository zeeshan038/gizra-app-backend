import prisma from '../../config/database';
import { getBusinessSetting } from './businessSettings';

/** Minimum completed orders before a customer is eligible to be shown the native review prompt. */
export const DEFAULT_MIN_ORDERS = 3;

/** Days between successive native review prompt recordings. */
export const DEFAULT_COOLDOWN_DAYS = 90;

/** Coalesce duplicate prompted recordings within this window (milliseconds). */
export const PROMPT_DEDUP_MS = 60_000;

/** Ratings at or below this value are flagged as requiring super-admin attention. */
export const LOW_RATING_THRESHOLD = 3;

export type AppFeedbackRow = {
  id: number;
  user_id: number;
  rating: number;
  comment: string | null;
  platform: string;
  app_version: string | null;
  status: string;
  resolved_at: string | null;
  resolved_by: number | null;
  created_at: string;
  updated_at: string;
};

function mapFeedbackRow(row: {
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

function normalizeComment(comment?: string | null): string | null {
  const trimmed = comment?.trim();
  return trimmed ? trimmed : null;
}

function feedbackPayloadMatches(
  existing: {
    rating: number;
    comment: string | null;
    platform: string;
    app_version: string | null;
  },
  input: { rating: number; comment: string | null; platform: string; app_version: string | null }
): boolean {
  return (
    existing.rating === input.rating &&
    (existing.comment ?? null) === input.comment &&
    existing.platform === input.platform &&
    (existing.app_version ?? null) === input.app_version
  );
}

export type UpsertAppFeedbackResult = {
  row: AppFeedbackRow;
  created: boolean;
  unchanged: boolean;
};

/** Upsert app feedback for a customer (one row per user). */
export async function upsertAppFeedback(input: {
  userId: number;
  rating: number;
  comment?: string | null;
  platform: string;
  app_version?: string | null;
}): Promise<UpsertAppFeedbackResult> {
  const status = input.rating <= LOW_RATING_THRESHOLD ? 'pending' : 'resolved';
  const comment = normalizeComment(input.comment);
  const app_version = input.app_version?.trim() || null;

  const existing = await prisma.app_feedback.findUnique({
    where: { user_id: BigInt(input.userId) },
  });

  if (
    existing &&
    feedbackPayloadMatches(existing, {
      rating: input.rating,
      comment,
      platform: input.platform,
      app_version,
    })
  ) {
    return { row: mapFeedbackRow(existing), created: false, unchanged: true };
  }

  if (!existing) {
    const row = await prisma.app_feedback.create({
      data: {
        user_id: BigInt(input.userId),
        rating: input.rating,
        comment,
        platform: input.platform,
        app_version,
        status,
      },
    });
    return { row: mapFeedbackRow(row), created: true, unchanged: false };
  }

  const row = await prisma.app_feedback.update({
    where: { user_id: BigInt(input.userId) },
    data: {
      rating: input.rating,
      comment,
      platform: input.platform,
      app_version,
      status,
      resolved_at: null,
      resolved_by: null,
    },
  });
  return { row: mapFeedbackRow(row), created: false, unchanged: false };
}

/** Returns the customer's existing feedback row, or null. */
export async function getAppFeedbackByUser(userId: number): Promise<AppFeedbackRow | null> {
  const row = await prisma.app_feedback.findUnique({
    where: { user_id: BigInt(userId) },
  });
  return row ? mapFeedbackRow(row) : null;
}

export type EligibilityResult = {
  eligible: boolean;
  reason: string;
  last_prompted_at: string | null;
  store_url_android: string | null;
  store_url_ios: string | null;
};

/**
 * Determines whether this customer should be shown the native store review prompt.
 * Eligibility is never gated on internal star ratings — only on order count and cooldown.
 */
export async function getReviewPromptEligibility(userId: number): Promise<EligibilityResult> {
  const [userRow, lastPrompt, storeAndroid, storeIos] = await Promise.all([
    prisma.users.findUnique({
      where: { id: BigInt(userId) },
      select: { order_count: true },
    }),
    prisma.app_review_prompts.findFirst({
      where: { user_id: BigInt(userId) },
      orderBy: { prompted_at: 'desc' },
      select: { prompted_at: true },
    }),
    getBusinessSetting('app_url_android'),
    getBusinessSetting('app_url_ios'),
  ]);

  const orderCount = Number(userRow?.order_count ?? 0);
  if (orderCount < DEFAULT_MIN_ORDERS) {
    return {
      eligible: false,
      reason: `Need at least ${DEFAULT_MIN_ORDERS} completed orders`,
      last_prompted_at: lastPrompt?.prompted_at.toISOString() ?? null,
      store_url_android: storeAndroid,
      store_url_ios: storeIos,
    };
  }

  if (lastPrompt) {
    const daysSince =
      (Date.now() - new Date(lastPrompt.prompted_at).getTime()) / (1000 * 60 * 60 * 24);
    if (daysSince < DEFAULT_COOLDOWN_DAYS) {
      return {
        eligible: false,
        reason: `Cooldown: ${DEFAULT_COOLDOWN_DAYS} days between prompts`,
        last_prompted_at: lastPrompt.prompted_at.toISOString(),
        store_url_android: storeAndroid,
        store_url_ios: storeIos,
      };
    }
  }

  return {
    eligible: true,
    reason: 'eligible',
    last_prompted_at: lastPrompt?.prompted_at.toISOString() ?? null,
    store_url_android: storeAndroid,
    store_url_ios: storeIos,
  };
}

/** Records that the native review prompt was shown (deduped within PROMPT_DEDUP_MS). */
export async function recordReviewPrompt(input: {
  userId: number;
  platform: string;
}): Promise<{ id: number; deduplicated: boolean }> {
  const userId = BigInt(input.userId);
  const recent = await prisma.app_review_prompts.findFirst({
    where: {
      user_id: userId,
      platform: input.platform,
      prompted_at: { gte: new Date(Date.now() - PROMPT_DEDUP_MS) },
    },
    orderBy: { prompted_at: 'desc' },
  });

  if (recent) {
    const row = await prisma.app_review_prompts.update({
      where: { id: recent.id },
      data: { prompted_at: new Date() },
    });
    return { id: Number(row.id), deduplicated: true };
  }

  const row = await prisma.app_review_prompts.create({
    data: {
      user_id: userId,
      platform: input.platform,
    },
  });
  return { id: Number(row.id), deduplicated: false };
}