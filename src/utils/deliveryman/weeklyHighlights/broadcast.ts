import { Prisma } from '@prisma/client';
import prisma from '../../../config/database';
import { sendFcmToTopic } from '../../notifications/fcm';
import { fcmTopicRoom } from '../../../sockets/rooms';
import { getSocketServer } from '../../../sockets/publish';
import { SocketEvents } from '../../../types/sockets/realtime';
import { FCM_TYPE_WEEKLY_HIGHLIGHTS, HIGHLIGHT_BROADCAST_STATUS } from './constants';

async function advisoryLockHighlight(tx: Prisma.TransactionClient, id: bigint): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dm:wh:broadcast:${id.toString()}`}))`;
}

async function zoneDriverTopic(zoneId: bigint): Promise<string> {
  const zone = await prisma.zones.findUnique({
    where: { id: zoneId },
    select: { deliveryman_wise_topic: true },
  });
  return zone?.deliveryman_wise_topic ?? `zone_${zoneId.toString()}_delivery_man`;
}

function buildHebrewPushTitle(weekKey: string): string {
  return `סיכום השבוע ${weekKey}`;
}

function buildHebrewPushBody(metrics: {
  most_deliveries_count: number | null;
  punch_card_achievers_count: number;
}): string {
  const parts: string[] = ['הישגי שליחים באזור שלך'];
  if (metrics.most_deliveries_count != null) {
    parts.push(`מוביל משלוחים: ${metrics.most_deliveries_count}`);
  }
  if (metrics.punch_card_achievers_count > 0) {
    parts.push(`עמדו ביעד השבועי: ${metrics.punch_card_achievers_count}`);
  }
  return parts.join(' · ');
}

function buildEnglishPushTitle(weekKey: string): string {
  return `Weekly recap ${weekKey}`;
}

function buildEnglishPushBody(metrics: {
  most_deliveries_count: number | null;
  punch_card_achievers_count: number;
}): string {
  const parts: string[] = ['Courier highlights in your zone'];
  if (metrics.most_deliveries_count != null) {
    parts.push(`Top deliveries: ${metrics.most_deliveries_count}`);
  }
  if (metrics.punch_card_achievers_count > 0) {
    parts.push(`Weekly target met: ${metrics.punch_card_achievers_count}`);
  }
  return parts.join(' · ');
}

export async function publishAndBroadcastWeeklyHighlight(
  highlightId: bigint,
  adminId?: number,
  options?: { manual?: boolean; dryRun?: boolean }
): Promise<{ ok: boolean; msg?: string }> {
  if (options?.dryRun) {
    return { ok: true, msg: 'dry_run' };
  }

  const result = await prisma.$transaction(async (tx) => {
    await advisoryLockHighlight(tx, highlightId);
    const row = await tx.dm_weekly_zone_highlights.findUnique({ where: { id: highlightId } });
    if (!row) return { ok: false as const, msg: 'Highlight not found' };

    if (options?.manual && row.broadcast_count > 0) {
      return { ok: false as const, msg: 'Already broadcast — duplicate manual send blocked' };
    }
    if (!options?.manual && row.auto_broadcasted) {
      return { ok: false as const, msg: 'Auto broadcast already sent' };
    }

    const now = new Date();
    const updated = await tx.dm_weekly_zone_highlights.update({
      where: { id: row.id },
      data: {
        published_at: row.published_at ?? now,
        broadcast_status: HIGHLIGHT_BROADCAST_STATUS.broadcast_sent,
        last_broadcast_at: now,
        last_broadcast_by_admin_id: adminId != null ? BigInt(adminId) : null,
        auto_broadcasted: options?.manual ? row.auto_broadcasted : true,
        broadcast_count: { increment: 1 },
        updated_at: now,
      },
    });

    return { ok: true as const, row: updated };
  });

  if (!result.ok) return result;

  const topic = await zoneDriverTopic(result.row.zone_id);
  const title = buildHebrewPushTitle(result.row.week_key);
  const body = buildHebrewPushBody(result.row);
  const titleEn = buildEnglishPushTitle(result.row.week_key);
  const bodyEn = buildEnglishPushBody(result.row);
  const eventId = result.row.highlight_public_id;

  const fcmPayload = {
    title,
    description: body,
    body,
    title_en: titleEn,
    description_en: bodyEn,
    body_en: bodyEn,
    type: FCM_TYPE_WEEKLY_HIGHLIGHTS,
    event_id: eventId,
    zone_id: Number(result.row.zone_id).toString(),
    week_key: result.row.week_key,
    highlight_id: eventId,
  };

  if (process.env.DM_WEEKLY_HIGHLIGHTS_PUSH_ENABLED === '1') {
    try {
      await sendFcmToTopic(topic, fcmPayload as any);
    } catch (e) {
      console.error('[weekly-highlights] FCM topic send failed', e);
    }
  } else {
    console.info('[weekly-highlights] FCM skipped (set DM_WEEKLY_HIGHLIGHTS_PUSH_ENABLED=1 to send)');
  }

  const io = getSocketServer();
  if (io) {
    io.to(fcmTopicRoom(topic)).emit(SocketEvents.DRIVER_WEEKLY_HIGHLIGHTS, {
      highlight_id: eventId,
      zone_id: Number(result.row.zone_id),
      week_key: result.row.week_key,
      period_id: Number(result.row.period_id),
      metrics: {
        most_deliveries_count: result.row.most_deliveries_count,
        most_deliveries_tie: result.row.most_deliveries_tie,
        fastest_duration_seconds: result.row.fastest_duration_seconds,
        punch_card_achievers_count: result.row.punch_card_achievers_count,
      },
    });
  }

  return { ok: true };
}

export async function tryAutoBroadcastWeeklyHighlight(highlightId: bigint): Promise<void> {
  await publishAndBroadcastWeeklyHighlight(highlightId, undefined, { manual: false });
}