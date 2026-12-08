/**
 * Test-only notification shields for scripts/test-whatsapp-e2e.ts (loaded before other backend imports).
 */
import { normalizePhoneE164 } from '../../src/utils/whatsapp/phone';

export const WHATSAPP_E2E_ALLOWLIST_E164 = '+923012631172';

export type WhatsappE2eMockMode = 'dry-run' | 'send';

let installed = false;

export function installWhatsappE2eMocks(mode: WhatsappE2eMockMode): void {
  if (installed) return;
  installed = true;
  process.env.GIZRA_WHATSAPP_E2E_ACTIVE = '1';

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fcm = require('../../src/utils/notifications/fcm') as typeof import('../../src/utils/notifications/fcm');
  fcm.sendFcmToDevice = async () => true;
  fcm.sendFcmToTopic = async () => true;
  fcm.trySendFcmToDevice = async () => ({ accepted: true });
  fcm.trySendFcmToTopic = async () => ({ accepted: true });

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const socket = require('../../src/sockets/orderRealtime') as typeof import('../../src/sockets/orderRealtime');
  socket.emitNewOrderRealtime = () => {};
  socket.emitOrderStatusRealtime = () => {};

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const sms = require('../../src/utils/notifications/sendOrderStatusSms') as typeof import('../../src/utils/notifications/sendOrderStatusSms');
  sms.sendOrderDeliveredSmsIfEnabled = async () => {};

  try {
    const pos = require('../../src/utils/pos/webhook/publisher') as typeof import('../../src/utils/pos/webhook/publisher');
    pos.enqueuePosOrderWebhook = async () => ({ enqueued: false, reason: 'e2e_mock' });
  } catch {
    /* optional */
  }

  const twilioClient = require('../../src/utils/whatsapp/client') as typeof import('../../src/utils/whatsapp/client');
  const originalSend = twilioClient.sendTwilioContentTemplate.bind(twilioClient);

  twilioClient.sendTwilioContentTemplate = async (
    input: import('../../src/utils/whatsapp/client').TwilioSendTemplateInput
  ) => {
    const allowed = normalizePhoneE164(WHATSAPP_E2E_ALLOWLIST_E164);
    const toDigits = input.toWhatsapp.replace(/^whatsapp:/i, '');
    const toNorm = normalizePhoneE164(toDigits);
    const redirectNorm = normalizePhoneE164(
      process.env.WHATSAPP_E2E_REDIRECT_TO?.trim() || WHATSAPP_E2E_ALLOWLIST_E164
    );

    if (!allowed || !toNorm) {
      throw new Error('[whatsapp-e2e] allowlist misconfigured');
    }

    const isAllowlisted =
      toNorm === allowed ||
      (redirectNorm != null && toNorm === redirectNorm) ||
      process.env.WHATSAPP_E2E_FIXTURE_PHONES?.split(',').some((p) => {
        const n = normalizePhoneE164(p.trim());
        return n != null && n === toNorm;
      });

    if (!isAllowlisted) {
      throw new Error(
        `[whatsapp-e2e] ABORT: refused WhatsApp send to ${input.toWhatsapp} (allowlist: ${WHATSAPP_E2E_ALLOWLIST_E164} only)`
      );
    }

    const target =
      mode === 'send'
        ? {
            ...input,
            toWhatsapp: input.toWhatsapp.startsWith('whatsapp:')
              ? `whatsapp:${allowed}`
              : allowed,
          }
        : input;

    if (mode === 'dry-run') {
      return {
        ok: true as const,
        sid: `DRY_RUN_${input.contentSid.slice(0, 8)}`,
        status: 'dry_run',
      };
    }
    return originalSend(target);
  };
}