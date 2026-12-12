import {
  isPosEscalationMasterEnabled,
  posEscalationThresholdMs,
  posEscalationWorkerPollMs,
} from './config';
import {
  backfillEligibleTimestamps,
  claimDueEscalationDeliveries,
  listOrdersDueForEscalation,
  processEscalationDelivery,
  releaseStaleVoiceDialingAttempts,
} from './deliveries';
import { enqueueEscalationForOrder } from './enqueue';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

export async function tickPosAckEscalation(): Promise<void> {
  if (!isPosEscalationMasterEnabled()) return;

  await backfillEligibleTimestamps(30);
  await releaseStaleVoiceDialingAttempts();

  const due = await listOrdersDueForEscalation(posEscalationThresholdMs(), 25);
  for (const row of due) {
    try {
      await enqueueEscalationForOrder(row.order_id, row.restaurant_id);
    } catch (e) {
      console.error('[pos-escalation] enqueue failed', row.order_id, e);
    }
  }

  const deliveries = await claimDueEscalationDeliveries(15);
  for (const row of deliveries) {
    try {
      await processEscalationDelivery(row);
    } catch (e) {
      console.error('[pos-escalation] delivery failed', row.id, e);
    }
  }
}

async function tick(): Promise<void> {
  if (ticking || !isPosEscalationMasterEnabled()) return;
  ticking = true;
  try {
    await tickPosAckEscalation();
  } catch (e) {
    console.error('[pos-escalation] worker tick error', e);
  } finally {
    ticking = false;
  }
}

export function startPosAckEscalationWorker(): void {
  if (timer) return;
  if (!isPosEscalationMasterEnabled()) {
    console.info('[pos-escalation] worker not started (POS_ESCALATION_ENABLED off)');
    return;
  }
  const ms = posEscalationWorkerPollMs();
  timer = setInterval(() => {
    void tick();
  }, ms);
  void tick();
  if (typeof timer.unref === 'function') timer.unref();
  console.info(`[pos-escalation] worker started poll=${ms}ms`);
}

export function stopPosAckEscalationWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}