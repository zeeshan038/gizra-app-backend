import { expireDuePromoStudioCampaigns } from './campaignService';
import { PROMO_STUDIO_EXPIRY_WORKER_POLL_MS } from './constants';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
  await expireDuePromoStudioCampaigns();
  } catch (err) {
    console.error('[promo-studio] expiry worker tick failed', err);
  } finally {
    ticking = false;
  }
}

export function startPromoStudioExpiryWorker(): void {
  if (timer) return;
  void tick();
  timer = setInterval(() => {
    void tick();
  }, PROMO_STUDIO_EXPIRY_WORKER_POLL_MS);
  console.log(
    `[promo-studio] expiry worker started (poll ${PROMO_STUDIO_EXPIRY_WORKER_POLL_MS}ms)`
  );
}