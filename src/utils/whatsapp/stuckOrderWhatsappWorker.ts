import { isWhatsappSuperAdminStuckOrderEnabled } from './config';
import { tickSuperAdminStuckOrderWhatsappScan } from './superAdminStuckOrderWhatsapp';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

const POLL_MS = 60_000;

async function tick(): Promise<void> {
  if (ticking || !isWhatsappSuperAdminStuckOrderEnabled()) return;
  ticking = true;
  try {
    await tickSuperAdminStuckOrderWhatsappScan();
  } catch (e) {
    console.error('[whatsapp] stuck-order scan error', e);
  } finally {
    ticking = false;
  }
}

export function startSuperAdminStuckOrderWhatsappWorker(): void {
  if (timer) return;
  if (!isWhatsappSuperAdminStuckOrderEnabled()) {
    console.info(
      '[whatsapp] super admin stuck-order worker not started (WHATSAPP_SUPER_ADMIN_STUCK_ORDER_ENABLED off)'
    );
    return;
  }
  timer = setInterval(() => {
    void tick();
  }, POLL_MS);
  void tick();
  if (typeof timer.unref === 'function') timer.unref();
  console.info(`[whatsapp] super admin stuck-order worker started poll=${POLL_MS}ms`);
}

export function stopSuperAdminStuckOrderWhatsappWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}