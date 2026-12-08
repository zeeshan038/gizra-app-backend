/**
 * Controlled WhatsApp E2E (development only).
 *
 * Default: dry-run (no Twilio POST). Pass --send for real delivery to +923012631172 only.
 */
import dotenv from 'dotenv';
import path from 'path';
import type { WhatsappE2eManifest } from './lib/whatsapp-e2e-fixtures';

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const sendMode = process.argv.includes('--send');
const cleanupMode = process.argv.includes('--cleanup');
const runIdArg = process.argv.find((a) => a.startsWith('--run-id='))?.split('=')[1]?.trim();

async function main(): Promise<void> {
  const {
    assertDevelopmentTarget,
    checkWhatsappE2eConfiguration,
    restaurantOrderDetailUrls,
    restaurantPanelBaseUrl,
  } = await import('./lib/whatsapp-e2e-env');
  const { installWhatsappE2eMocks, WHATSAPP_E2E_ALLOWLIST_E164 } = await import(
    './lib/whatsapp-e2e-mocks'
  );
  const { cleanupWhatsappE2eRun, createWhatsappE2eFixtures, newRunId } = await import(
    './lib/whatsapp-e2e-fixtures'
  );

  installWhatsappE2eMocks(sendMode ? 'send' : 'dry-run');

  // Backend imports only after mocks are patched
  const { executePlaceOrder } = await import('../src/controllers/consumer/placeOrderLogic');
  const { buildRestaurantNewOrderV3Variables, dispatchIncomingOrderWhatsappFulfillment } =
    await import('../src/utils/whatsapp/incomingOrderWhatsapp');
  const { notifyOrderWhatsapp } = await import('../src/utils/whatsapp/orderNotify');
  const { dispatchDriverOrderRequestWhatsappForPool } = await import(
    '../src/utils/whatsapp/driverOrderRequestWhatsapp'
  );
  const { getNotificationOutboxRolloutCutoff } = await import(
    '../src/utils/payment/notificationOutboxRollout'
  );
  const { contentSidEnvName, resolveContentSid } = await import('../src/utils/whatsapp/config');
  const prisma = (await import('../src/config/database')).default;

  type StepResult = {
    role: string;
    messageType: string;
    orderId: string;
    contentSid: string | null;
    contentSidEnv: string;
    twilioSid: string | null;
    status: string;
    failureReason: string | null;
    variable5?: string;
    toPhone?: string;
  };

  async function latestWhatsappRow(orderId: string, messageType: string) {
    const rows = await prisma.whatsapp_messages.findMany({
      where: { order_id: Number(orderId), message_type: messageType },
      orderBy: { id: 'desc' },
      take: 1,
    });
    return rows[0] ?? null;
  }

  async function runCleanup(): Promise<void> {
    if (!runIdArg) {
      console.error('Usage: npm run test:whatsapp-e2e:cleanup -- --run-id=<runId>');
      process.exit(1);
    }
    assertDevelopmentTarget();
    await cleanupWhatsappE2eRun(runIdArg);
    console.log(`Cleaned up WhatsApp E2E run ${runIdArg}`);
  }

  async function placeCodOrder(manifest: WhatsappE2eManifest): Promise<{ orderId: string }> {
    const cutoff = await getNotificationOutboxRolloutCutoff();
    if (!cutoff) {
      throw new Error(
        'Rollout cutoff missing — set NOTIFICATION_OUTBOX_ROLLOUT_CUTOFF_AT or run migration'
      );
    }

    const user = await prisma.users.findUnique({ where: { id: BigInt(manifest.customerUserId) } });
    if (!user) throw new Error('Test customer missing');

    const placed = await executePlaceOrder({
      payload: {
        restaurant_id: manifest.restaurantId,
        payment_method: 'cash_on_delivery',
        order_type: 'delivery',
        delivery_address_id: manifest.addressId,
        distance: 2,
        dm_tips: 0,
        is_buy_now: true,
        order_note: `whatsapp-e2e ${manifest.runId}`,
        items: [
          {
            item_id: manifest.foodId,
            item_type: 'Food',
            quantity: 1,
            add_on_ids: [],
            add_on_qtys: [],
          },
        ],
      },
      userId: manifest.customerUserId,
      isGuest: false,
      user,
      deferPostCommitSideEffects: true,
    });

    const order = placed.order;
    if (!order) {
      throw new Error('executePlaceOrder did not return an order row');
    }
    const orderId = order.id.toString();
    const anchor = order.confirmed ?? order.created_at ?? new Date();
    if (anchor.getTime() < cutoff.getTime()) {
      throw new Error(
        `Order ${orderId} anchor ${anchor.toISOString()} is before rollout cutoff ${cutoff.toISOString()}`
      );
    }
    return { orderId };
  }

  async function runNotificationSteps(orderId: string, restaurantId: number): Promise<StepResult[]> {
    const locale = 'en' as const;
    const order = await prisma.orders.findUniqueOrThrow({ where: { id: BigInt(orderId) } });
    const amount = Number(order.order_amount) || 0;
    const results: StepResult[] = [];

    await notifyOrderWhatsapp(order);
    {
      const row = await latestWhatsappRow(orderId, 'order_confirmed');
      results.push({
        role: 'customer',
        messageType: 'order_confirmed',
        orderId,
        contentSid: resolveContentSid('order_confirmed', locale),
        contentSidEnv: contentSidEnvName('order_confirmed', locale),
        twilioSid: row?.twilio_sid ?? null,
        status: row?.status ?? (sendMode ? 'unknown' : 'dry_run'),
        failureReason: row?.error_message ?? null,
        toPhone: row?.to_phone ?? WHATSAPP_E2E_ALLOWLIST_E164,
      });
    }

    const incoming = await dispatchIncomingOrderWhatsappFulfillment({
      orderId,
      restaurantId,
      orderAmount: amount,
    });

    {
      const row = await latestWhatsappRow(orderId, 'restaurant_new_order_v3');
      let variable5: string | undefined;
      if (row?.variables_json) {
        try {
          const vars = JSON.parse(row.variables_json) as Record<string, string>;
          variable5 = vars['5'];
        } catch {
          /* ignore */
        }
      }
      const restaurant = await prisma.restaurants.findUnique({
        where: { id: BigInt(restaurantId) },
        select: { name: true },
      });
      const expectedVars = buildRestaurantNewOrderV3Variables({
        restaurantName: restaurant?.name ?? 'Restaurant',
        orderNumber: orderId,
        orderId,
        orderAmount: amount,
        orderType: order.order_type,
        locale,
      });
      if (expectedVars['5'] !== orderId) {
        throw new Error('V3 variable 5 builder sanity check failed');
      }
      if (variable5 && variable5 !== orderId) {
        throw new Error(`V3 variable 5 in DB is ${variable5}, expected ${orderId}`);
      }
      results.push({
        role: 'restaurant_v3',
        messageType: 'restaurant_new_order_v3',
        orderId,
        contentSid: resolveContentSid('restaurant_new_order_v3', locale),
        contentSidEnv: contentSidEnvName('restaurant_new_order_v3', locale),
        twilioSid: row?.twilio_sid ?? null,
        status: row?.status ?? (incoming.restaurant.stampChannel ? 'handed_off' : 'skipped'),
        failureReason:
          row?.error_message ??
          (!incoming.restaurant.stampChannel ? incoming.restaurant.reason ?? null : null),
        variable5: variable5 ?? expectedVars['5'],
        toPhone: row?.to_phone ?? WHATSAPP_E2E_ALLOWLIST_E164,
      });
    }

    {
      const row = await latestWhatsappRow(orderId, 'super_admin_new_order');
      results.push({
        role: 'super_admin',
        messageType: 'super_admin_new_order',
        orderId,
        contentSid: resolveContentSid('super_admin_new_order', locale),
        contentSidEnv: contentSidEnvName('super_admin_new_order', locale),
        twilioSid: row?.twilio_sid ?? null,
        status: row?.status ?? (incoming.admin.stampChannel ? 'handed_off' : 'skipped'),
        failureReason:
          row?.error_message ??
          (!incoming.admin.stampChannel ? incoming.admin.reason ?? null : null),
        toPhone: row?.to_phone ?? WHATSAPP_E2E_ALLOWLIST_E164,
      });
    }

    await dispatchDriverOrderRequestWhatsappForPool(order);
    {
      const row = await latestWhatsappRow(orderId, 'driver_order_request');
      results.push({
        role: 'driver',
        messageType: 'driver_order_request',
        orderId,
        contentSid: resolveContentSid('driver_order_request', locale),
        contentSidEnv: contentSidEnvName('driver_order_request', locale),
        twilioSid: row?.twilio_sid ?? null,
        status: row?.status ?? 'handed_off',
        failureReason: row?.error_message ?? null,
        toPhone: row?.to_phone ?? '(fixture phone, redirected to allowlist on --send)',
      });
    }

    return results;
  }

  if (cleanupMode) {
    await runCleanup();
    await prisma.$disconnect();
    return;
  }

  const { databaseUrlHost, apiPublicUrl } = assertDevelopmentTarget();
  const config = await checkWhatsappE2eConfiguration('en');
  console.log(JSON.stringify({ phase: 'preflight', databaseUrlHost, apiPublicUrl, sendMode, config }, null, 2));
  if (!config.ok) {
    console.error('Configuration check failed. Fix env flags / Content SIDs before running.');
    process.exit(1);
  }
  for (const w of config.warnings) console.warn(`[warn] ${w}`);

  const runId = runIdArg ?? newRunId();
  console.log(`\n=== WhatsApp E2E run ${runId} (${sendMode ? 'LIVE SEND' : 'DRY RUN'}) ===\n`);

  const manifest = await createWhatsappE2eFixtures(runId);
  const { orderId } = await placeCodOrder(manifest);
  const steps = await runNotificationSteps(orderId, manifest.restaurantId);
  const urls = restaurantOrderDetailUrls(orderId);

  console.log('\n=== Test restaurant login (vendor panel) ===');
  console.log(`  email:    ${manifest.vendorEmail}`);
  console.log(`  password: ${manifest.vendorPassword}`);
  console.log(`  panel:    ${restaurantPanelBaseUrl()}`);

  console.log('\n=== Order detail URLs (development panel) ===');
  console.log(`  direct:   ${urls.orderDetailUrl}`);
  console.log(`  login:    ${urls.loginThenOrderUrl}`);
  console.log(`  note:     ${urls.note}`);
  console.log(`  V3 var 5 / View Order button order id: ${orderId}`);

  console.log('\n=== Results ===');
  console.log(
    JSON.stringify(
      {
        runId,
        orderId,
        sendMode,
        allowlist: WHATSAPP_E2E_ALLOWLIST_E164,
        backend: apiPublicUrl,
        steps,
      },
      null,
      2
    )
  );

  console.log('\n=== Cleanup (test records only) ===');
  console.log(`npm run test:whatsapp-e2e:cleanup -- --run-id=${runId}`);

  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});