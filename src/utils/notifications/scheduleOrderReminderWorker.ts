import { tickScheduledOrderVendorReminders } from './scheduleOrderReminder';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

const POLL_MS = 60_000;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await tickScheduledOrderVendorReminders();
  } catch (e) {
    console.error('[schedule-reminder] worker tick error', e);
  } finally {
    ticking = false;
  }
}

export function startScheduleOrderReminderWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    void tick();
  }, POLL_MS);
  void tick();
  if (typeof timer.unref === 'function') timer.unref();
  console.info(`[schedule-reminder] worker started poll=${POLL_MS}ms`);
}

export function stopScheduleOrderReminderWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}