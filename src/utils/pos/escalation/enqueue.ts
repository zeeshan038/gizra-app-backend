import { normalizePhoneE164 } from '../../whatsapp/phone';
import { enqueueEscalationDelivery } from './deliveries';
import { revalidateOrderForEscalationSend } from './revalidate';
import { resolveEscalationRecipients } from './whatsappEscalation';
import { isPosEscalationVoiceEnabled, isPosEscalationWhatsappEnabled } from './config';
import { isPartnerSandboxIsolatedRestaurant } from '../sandbox/partnerSandboxIsolation';

export async function enqueueEscalationForOrder(
  orderId: string,
  restaurantId: string
): Promise<void> {
  if (isPartnerSandboxIsolatedRestaurant(restaurantId)) return;

  const valid = await revalidateOrderForEscalationSend(orderId, restaurantId);
  if (!valid.ok) return;

  const recipients = await resolveEscalationRecipients(Number(restaurantId));
  if (!recipients.length) return;

  for (const recipient of recipients) {
    const e164 = normalizePhoneE164(recipient.phone);
    if (!e164) continue;

    if (isPosEscalationWhatsappEnabled()) {
      await enqueueEscalationDelivery({
        orderId,
        restaurantId: Number(restaurantId),
        channel: 'whatsapp',
        recipientE164: e164,
        locale: recipient.locale,
      });
    }
    if (isPosEscalationVoiceEnabled()) {
      await enqueueEscalationDelivery({
        orderId,
        restaurantId: Number(restaurantId),
        channel: 'voice',
        recipientE164: e164,
        locale: recipient.locale,
      });
    }
  }
}