import { tickScheduledDriverPoolBroadcasts } from './orderPoolBroadcast';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

const POLL_MS = 60_000;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await tickScheduledDriverPoolBroadcasts();
  } catch (e) {
    console.error('[driver-pool] worker tick error', e);
  } finally {
    ticking = false;
  }
}

export function startScheduledDriverPoolBroadcastWorker(): void {
  if (timer) return;
  timer = setInterval(() => {
    void tick();
  }, POLL_MS);
  void tick();
  if (typeof timer.unref === 'function') timer.unref();
  console.info(`[driver-pool] scheduled broadcast worker started poll=${POLL_MS}ms`);
}

export function stopScheduledDriverPoolBroadcastWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}