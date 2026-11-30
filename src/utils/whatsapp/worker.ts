import prisma from '../../config/database';
import { isWhatsappMasterEnabled, whatsappWorkerPollMs } from './config';
import { enqueueBroadcastRecipients } from './broadcast';
import { sendQueuedWhatsappMessage } from './messages';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

async function tickBroadcasts(): Promise<void> {
  const due = await prisma.whatsapp_broadcasts.findMany({
    where: { status: 'queued' },
    orderBy: { id: 'asc' },
    take: 3,
  });
  for (const b of due) {
    try {
      await enqueueBroadcastRecipients(b.id);
    } catch (e) {
      console.error('[whatsapp] broadcast expand failed', e);
      await prisma.whatsapp_broadcasts.update({
        where: { id: b.id },
        data: {
          status: 'failed',
          error_message: (e instanceof Error ? e.message : String(e)).slice(0, 500),
          updated_at: new Date(),
        },
      });
    }
  }

  // Mark sending broadcasts complete when no queued children remain
  const sending = await prisma.whatsapp_broadcasts.findMany({
    where: { status: 'sending' },
    take: 10,
  });
  for (const b of sending) {
    const pending = await prisma.whatsapp_messages.count({
      where: {
        broadcast_id: Number(b.id),
        status: 'queued',
      },
    });
    if (pending > 0) continue;

    const [sent, failed] = await Promise.all([
      prisma.whatsapp_messages.count({
        where: {
          broadcast_id: Number(b.id),
          status: { in: ['sent', 'delivered', 'read'] },
        },
      }),
      prisma.whatsapp_messages.count({
        where: {
          broadcast_id: Number(b.id),
          status: { in: ['failed', 'undelivered'] },
        },
      }),
    ]);

    await prisma.whatsapp_broadcasts.update({
      where: { id: b.id },
      data: {
        status: 'completed',
        sent_count: sent,
        failed_count: failed,
        completed_at: new Date(),
        updated_at: new Date(),
      },
    });
  }
}

async function tickQueuedMessages(): Promise<void> {
  const now = new Date();
  const due = await prisma.whatsapp_messages.findMany({
    where: {
      status: { in: ['queued', 'failed'] },
      twilio_sid: null,
      OR: [{ next_attempt_at: null }, { next_attempt_at: { lte: now } }],
      // OTP failures are not retried safely (vars redacted)
      NOT: { message_type: 'login_otp', status: 'failed' },
    },
    orderBy: { id: 'asc' },
    take: 25,
  });

  for (const row of due) {
    if (row.message_type === 'login_otp') continue;
    if (row.twilio_sid) continue;
    try {
      await sendQueuedWhatsappMessage(row.id);
    } catch (e) {
      console.error('[whatsapp] send queued failed', row.id.toString(), e);
    }
  }
}

async function tick(): Promise<void> {
  if (ticking || !isWhatsappMasterEnabled()) return;
  ticking = true;
  try {
    await tickBroadcasts();
    await tickQueuedMessages();
  } catch (e) {
    console.error('[whatsapp] worker tick error', e);
  } finally {
    ticking = false;
  }
}

export function startWhatsappWorker(): void {
  if (timer) return;
  if (!isWhatsappMasterEnabled()) {
    console.info('[whatsapp] worker not started (WHATSAPP_ENABLED off)');
    return;
  }
  const ms = whatsappWorkerPollMs();
  timer = setInterval(() => {
    void tick();
  }, ms);
  void tick();
  console.info(`[whatsapp] worker started poll=${ms}ms`);
}

export function stopWhatsappWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
