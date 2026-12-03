import prisma from '../../config/database';
import {
  isWhatsappRestaurantDailySalesEnabled,
  restaurantDailySalesMode,
} from './config';
import {
  sendRestaurantDailySalesWhatsapp,
  shouldSendDailySalesNow,
} from './restaurantNotify';

let timer: NodeJS.Timeout | null = null;
let ticking = false;

async function tickDailySales(): Promise<void> {
  if (!isWhatsappRestaurantDailySalesEnabled()) return;

  const mode = restaurantDailySalesMode();
  const restaurants = await prisma.restaurants.findMany({
    where: { status: true, active: true },
    select: { id: true, closeing_time: true },
    take: 5000,
  });

  for (const r of restaurants) {
    const check = shouldSendDailySalesNow({
      mode,
      closeingTime: r.closeing_time,
    });
    if (!check.due) continue;

    try {
      const result = await sendRestaurantDailySalesWhatsapp({
        restaurantId: Number(r.id),
        reportDateYmd: check.reportDateYmd,
      });
      if (result.sent) {
        console.info(
          `[whatsapp] daily sales sent restaurant=${r.id} date=${check.reportDateYmd}`
        );
      }
    } catch (e) {
      console.error('[whatsapp] daily sales failed', r.id.toString(), e);
    }
  }
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await tickDailySales();
  } catch (e) {
    console.error('[whatsapp] daily sales worker error', e);
  } finally {
    ticking = false;
  }
}

export function startRestaurantDailySalesWorker(): void {
  if (timer) return;
  if (!isWhatsappRestaurantDailySalesEnabled()) {
    console.info(
      '[whatsapp] restaurant daily sales worker not started (WHATSAPP_RESTAURANT_DAILY_SALES_ENABLED off)'
    );
    return;
  }
  // Check every minute for closing/midnight windows
  timer = setInterval(() => {
    void tick();
  }, 60_000);
  void tick();
  console.info('[whatsapp] restaurant daily sales worker started');
}

export function stopRestaurantDailySalesWorker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
