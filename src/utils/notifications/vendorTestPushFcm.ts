import { isFirebaseReady } from '../../config/firebase';
import {
  isFcmCredentialsConfigured,
  maskFcmToken,
  trySendFcmToDevice,
  trySendFcmToTopic,
  type FcmAcceptanceResult,
  type FcmPushData,
} from './fcm';
import {
  buildVendorNewOrderFcmDiagnostics,
  interpretVendorNewOrderFcmAttempts,
  type VendorNewOrderFcmDiagnostics,
  type VendorPushTargets,
} from './sendOrderNotification';
import { vendorRestaurantMessageTopic } from '../vendor/pushTopics';
import { fcmSendOptionsForPosVendorNewOrder, posVendorIncomingOrderEventId } from './posVendorFcm';

export type VendorTestPushDeviceResult = {
  slot: 'mobile' | 'web';
  token_masked: string | null;
  accepted: boolean;
  reason?: string;
};

export type VendorTestPushTopicResult = {
  topic: string;
  accepted: boolean;
  reason?: string;
};

/** Legacy `delivery.device` / `delivery.topic` strings (POS clients). */
export function formatVendorTestPushLegacyDelivery(input: {
  pushAllowed: boolean;
  topic: string;
  topicResult: VendorTestPushTopicResult | null;
  devices: VendorTestPushDeviceResult[];
}): { device: string; topic: string } {
  if (!input.pushAllowed) {
    return { device: 'skipped', topic: 'skipped' };
  }

  const hadDeviceTokens = input.devices.length > 0;
  let device: string;
  if (!hadDeviceTokens) {
    device = 'no_token — call PUT /api/vendor/fcm-token';
  } else {
    const anyAccepted = input.devices.some((d) => d.accepted);
    if (anyAccepted) {
      const allAccepted = input.devices.every((d) => d.accepted);
      device = allAccepted ? 'sent' : 'sent_partial_firebase_accepted';
    } else {
      const reason =
        input.devices.map((d) => d.reason).find(Boolean) ?? 'fcm_rejected';
      device = `firebase_rejected:${reason}`;
    }
  }

  let topic: string;
  if (!input.topicResult) {
    topic = 'skipped';
  } else if (input.topicResult.accepted) {
    topic = `sent:${input.topic}`;
  } else {
    topic = `firebase_rejected:${input.topicResult.reason ?? 'fcm_rejected'}`;
  }

  return { device, topic };
}

export type VendorTestPushFcmResult = {
  payload: FcmPushData;
  topic: string;
  devices: VendorTestPushDeviceResult[];
  topicResult: VendorTestPushTopicResult | null;
  diagnostics: VendorNewOrderFcmDiagnostics;
  dispatchReason?: string;
  firebaseAccepted: boolean;
  legacyDelivery: { device: string; topic: string };
};

function buildTestPushPayload(restaurantId: number): FcmPushData {
  return {
    title: 'Test order',
    description: 'Gizra test — if you see this, POS push is working',
    order_id: '0',
    restaurant_id: restaurantId,
    image: '',
    type: 'new_order',
    order_type: 'delivery',
    event_id: posVendorIncomingOrderEventId({
      restaurant_id: restaurantId,
      order_id: '0',
      fcm_type: 'new_order',
    }),
  };
}

async function sendDeviceSlot(
  slot: 'mobile' | 'web',
  token: string | null | undefined,
  payload: FcmPushData,
  options?: import('./fcm').FcmSendOptions
): Promise<{ detail: VendorTestPushDeviceResult; attempt: FcmAcceptanceResult } | null> {
  const trimmed = token?.trim();
  if (!trimmed) {
    return null;
  }
  const attempt = await trySendFcmToDevice(trimmed, payload, options);
  return {
    detail: {
      slot,
      token_masked: maskFcmToken(trimmed),
      accepted: attempt.accepted,
      reason: attempt.reason,
    },
    attempt,
  };
}

export async function runVendorTestPushFcm(input: {
  restaurantId: number;
  recipientPushOn: boolean;
  targets: VendorPushTargets;
}): Promise<VendorTestPushFcmResult> {
  const topic = vendorRestaurantMessageTopic(input.restaurantId);
  const payload = buildTestPushPayload(input.restaurantId);
  const posFcmOptions = fcmSendOptionsForPosVendorNewOrder('new_order');
  const pushAllowed = input.recipientPushOn;

  const deviceSends: Array<{ detail: VendorTestPushDeviceResult; attempt: FcmAcceptanceResult }> =
    [];
  if (pushAllowed) {
    const mobile = await sendDeviceSlot('mobile', input.targets.firebase_token, payload, posFcmOptions);
    if (mobile) deviceSends.push(mobile);
    const webRaw = input.targets.fcm_token_web?.trim();
    const mobileRaw = input.targets.firebase_token?.trim();
    if (webRaw && webRaw !== mobileRaw) {
      const web = await sendDeviceSlot('web', input.targets.fcm_token_web, payload, posFcmOptions);
      if (web) deviceSends.push(web);
    }
  }

  let topicResult: VendorTestPushTopicResult | null = null;
  let topicAttempt: FcmAcceptanceResult | null = null;
  if (pushAllowed) {
    const attempt = await trySendFcmToTopic(topic, payload, posFcmOptions);
    topicAttempt = attempt;
    topicResult = {
      topic,
      accepted: attempt.accepted,
      reason: attempt.reason,
    };
  }

  const devices = deviceSends.map((d) => d.detail);
  const deviceAttempts = deviceSends.map((d) => d.attempt);
  const hadDeviceTokens = devices.length > 0;

  const diagnostics = buildVendorNewOrderFcmDiagnostics({
    pushAllowed,
    topicAttempt,
    deviceAttempts,
  });
  const dispatch = interpretVendorNewOrderFcmAttempts({
    pushAllowed,
    topicAttempt,
    deviceAttempts,
    hadDeviceTokens,
  });

  const firebaseAccepted =
    pushAllowed &&
    (diagnostics.topicAccepted || (diagnostics.deviceAcceptedCount ?? 0) > 0);

  return {
    payload,
    topic,
    devices,
    topicResult,
    diagnostics,
    dispatchReason: dispatch.reason,
    firebaseAccepted,
    legacyDelivery: formatVendorTestPushLegacyDelivery({
      pushAllowed,
      topic,
      topicResult,
      devices,
    }),
  };
}

export function vendorTestPushMeta() {
  return {
    firebase_ready: isFirebaseReady,
    fcm_configured: isFcmCredentialsConfigured(),
    firebase_acceptance_note:
      'sent / sent:topic means Firebase accepted the message, not guaranteed device tray delivery.',
  };
}