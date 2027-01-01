import { getMessaging } from 'firebase-admin/messaging';
import { isFirebaseReady } from '../../config/firebase';
import { clearVendorFcmTokenIfExactMatch } from './vendorFcmTokenMaintenance';

export type FcmPushData = {
  title: string;
  description: string;
  order_id?: string | number;
  restaurant_id?: string | number;
  image?: string;
  type: string;
  order_type?: string;
  order_status?: string;
  processing_time?: string;
  cooking_time_minutes?: string;
  /** Stable dedup id (POS incoming order — FCM + socket). */
  event_id?: string;
  /** Gizra platform order id (same as order_id for delivery jobs). */
  gizra_order_id?: string;
  /** Restaurant POS / ticket number when provided on request-driver. */
  restaurant_order_ref?: string;
  /** Primary label for driver UI — POS ref when set, else gizra_order_id. */
  display_order_number?: string;
  order_source?: string;
  is_manual_dispatch?: string;
  /** Wallet credit: ledger row id and amount in ₪. */
  wallet_transaction_id?: string;
  amount?: string;
};

export type FcmSendOptions = {
  /** High-priority data-only (no display notification). Used for POS new_order when env enabled. */
  dataOnly?: boolean;
};

export type FcmSendOutcome = {
  accepted: boolean;
  /** Device token permanently invalid — exact match safe to clear from vendors table. */
  unregisteredDeviceToken?: boolean;
};

/** Firebase Admin / HTTP error codes that mean the device token should be removed. */
export function isPermanentFcmUnregisteredError(code: string): boolean {
  const c = code.trim().toLowerCase();
  return (
    c === 'messaging/registration-token-not-registered' ||
    c === 'messaging/invalid-registration-token'
  );
}

export function isLegacyFcmNotRegisteredError(error: string | undefined): boolean {
  return error === 'NotRegistered' || error === 'InvalidRegistration';
}

/** FCM `data` map — StackFood / legacy PHP uses `body` (not `description`) for POS & driver apps. */
function buildStringData(data: FcmPushData): Record<string, string> {
  const description = data.description != null ? String(data.description) : '';
  const type = data.type != null ? String(data.type) : '';
  const orderId = data.order_id != null && data.order_id !== '' ? String(data.order_id) : '';

  const raw: Record<string, string | undefined> = {
    title: data.title != null ? String(data.title) : undefined,
    description,
    body: description,
    order_id: orderId || undefined,
    restaurant_id:
      data.restaurant_id != null && data.restaurant_id !== ''
        ? String(data.restaurant_id)
        : undefined,
    type: type || undefined,
    order_type: data.order_type != null ? String(data.order_type) : undefined,
    order_status: data.order_status != null ? String(data.order_status) : undefined,
    image: data.image != null ? String(data.image) : undefined,
    image_full_url: data.image != null ? String(data.image) : undefined,
    processing_time: data.processing_time,
    cooking_time_minutes: data.cooking_time_minutes,
    gizra_order_id: data.gizra_order_id,
    restaurant_order_ref: data.restaurant_order_ref,
    display_order_number: data.display_order_number,
    order_source: data.order_source,
    is_manual_dispatch: data.is_manual_dispatch,
    wallet_transaction_id: data.wallet_transaction_id,
    amount: data.amount,
    event_id: data.event_id != null ? String(data.event_id) : undefined,
    sound: 'notification.wav',
  };

  if (orderId) {
    raw.title_loc_key = orderId;
    raw.body_loc_key = type || 'new_order';
  } else if (type) {
    raw.body_loc_key = type;
  }

  return Object.fromEntries(
    Object.entries(raw)
      .filter(([, v]) => v != null && v !== '')
      .map(([k, v]) => [k, String(v)])
  );
}

function fcmImageUrl(data: FcmPushData): string | undefined {
  const image = data.image?.trim();
  return image || undefined;
}

/** Legacy PHP puts image on notification + android + data; required for rich pushes / Flutter. */
function buildDisplayNotification(data: FcmPushData) {
  const imageUrl = fcmImageUrl(data);
  return {
    notification: {
      title: String(data.title),
      body: String(data.description),
      ...(imageUrl ? { imageUrl } : {}),
    },
    android: {
      priority: 'high' as const,
      notification: {
        channelId: 'stackfood',
        sound: 'notification.wav',
        ...(imageUrl ? { imageUrl } : {}),
      },
    },
    apns: {
      headers: { 'apns-priority': '10' },
      payload: {
        aps: {
          sound: 'notification.wav',
          ...(imageUrl ? { 'mutable-content': 1 } : {}),
        },
      },
      ...(imageUrl ? { fcmOptions: { imageUrl } } : {}),
    },
  };
}

async function sendViaFirebaseAdmin(
  target: { token: string } | { topic: string },
  data: FcmPushData,
  options?: FcmSendOptions
): Promise<FcmSendOutcome> {
  if (!isFirebaseReady) return { accepted: false };

  const stringData = buildStringData(data);
  try {
    const messageId = await getMessaging().send(
      buildAdminMessageBody(target, stringData, data, options) as Parameters<
        ReturnType<typeof getMessaging>['send']
      >[0]
    );
    const targetLabel =
      'token' in target ? `device:${maskFcmToken(target.token) ?? 'token'}` : `topic:${target.topic}`;
    const img = fcmImageUrl(data);
    console.log(
      `[notify] FCM ok (${targetLabel}) messageId=${messageId} type=${data.type}${options?.dataOnly ? ' data_only=yes' : ''}${img ? ' image=yes' : ' image=no'}`
    );
    return { accepted: true };
  } catch (error: unknown) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: string }).code)
        : '';
    console.error('[notify] Firebase Admin send failed', error);
    const deviceTarget = 'token' in target;
    if (deviceTarget && isPermanentFcmUnregisteredError(code)) {
      console.warn(
        '[notify] FCM device token unregistered — clearing vendor row if exact match',
        maskFcmToken(target.token)
      );
      return { accepted: false, unregisteredDeviceToken: true };
    }
    return { accepted: false };
  }
}

async function getGoogleAccessToken(serviceAccountJson: string): Promise<string | null> {
  try {
    const creds = JSON.parse(serviceAccountJson);
    const jwt = await import('jsonwebtoken');
    const now = Math.floor(Date.now() / 1000);
    const assertion = jwt.sign(
      {
        iss: creds.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      },
      creds.private_key,
      { algorithm: 'RS256' }
    );

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });
    const json = (await res.json()) as { access_token?: string };
    return json.access_token ?? null;
  } catch {
    return null;
  }
}

function legacyDataPayload(data: FcmPushData): Record<string, string> {
  const base: Record<string, string> = {
    title: String(data.title),
    body: String(data.description),
    description: String(data.description),
    order_id: data.order_id != null ? String(data.order_id) : '',
    type: String(data.type),
    order_type: String(data.order_type ?? ''),
    order_status: String(data.order_status ?? ''),
    image: String(data.image ?? ''),
    sound: 'notification.wav',
  };
  if (data.restaurant_id != null && data.restaurant_id !== '') {
    base.restaurant_id = String(data.restaurant_id);
  }
  if (data.wallet_transaction_id) base.wallet_transaction_id = data.wallet_transaction_id;
  if (data.amount) base.amount = data.amount;
  if (data.event_id) base.event_id = data.event_id;
  if (data.gizra_order_id) base.gizra_order_id = data.gizra_order_id;
  if (data.restaurant_order_ref) base.restaurant_order_ref = data.restaurant_order_ref;
  if (data.display_order_number) base.display_order_number = data.display_order_number;
  if (data.order_source) base.order_source = data.order_source;
  if (data.is_manual_dispatch) base.is_manual_dispatch = data.is_manual_dispatch;
  if (data.event_id) base.event_id = String(data.event_id);
  return base;
}

function parseHttpV1Unregistered(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as {
      error?: { details?: Array<{ errorCode?: string }> };
    };
    const codes = parsed.error?.details?.map((d) => d.errorCode) ?? [];
    return codes.includes('UNREGISTERED');
  } catch {
    return false;
  }
}

function buildAdminMessageBody(
  target: { token: string } | { topic: string },
  stringData: Record<string, string>,
  data: FcmPushData,
  options?: FcmSendOptions
) {
  if (options?.dataOnly) {
    return {
      ...target,
      data: stringData,
      android: { priority: 'high' as const, ttl: 0 },
      apns: {
        headers: {
          'apns-priority': '10',
          'apns-push-type': 'background',
        },
        payload: {
          aps: {
            'content-available': 1,
            sound: 'notification.mp3',
          },
        },
      },
    };
  }
  const display = buildDisplayNotification(data);
  return {
    ...target,
    ...display,
    data: stringData,
  };
}

async function finalizeDeviceSendOutcome(
  token: string,
  outcome: FcmSendOutcome
): Promise<boolean> {
  if (outcome.unregisteredDeviceToken) {
    void clearVendorFcmTokenIfExactMatch(token);
  }
  return outcome.accepted;
}

/** Device token — mirrors PHP `send_push_notif_to_device`. Returns true when FCM accepted the message. */
export async function sendFcmToDevice(
  token: string,
  data: FcmPushData,
  options?: FcmSendOptions
): Promise<boolean> {
  if (!token?.trim()) return false;

  const trimmed = token.trim();
  const adminOutcome = await sendViaFirebaseAdmin({ token: trimmed }, data, options);
  if (adminOutcome.accepted || adminOutcome.unregisteredDeviceToken) {
    return finalizeDeviceSendOutcome(trimmed, adminOutcome);
  }

  const serverKey = process.env.FCM_SERVER_KEY;
  const projectId = process.env.FIREBASE_PROJECT_ID;

  const imageUrl = fcmImageUrl(data);
  const legacyData = legacyDataPayload(data);

  if (serverKey) {
    const payload: Record<string, unknown> = {
      to: trimmed,
      priority: 'high',
      data: legacyData,
    };
    if (!options?.dataOnly) {
      payload.notification = {
        title: String(data.title),
        body: String(data.description),
        sound: 'notification.wav',
        ...(imageUrl ? { image: imageUrl } : {}),
      };
    }
    const res = await fetch('https://fcm.googleapis.com/fcm/send', {
      method: 'POST',
      headers: {
        Authorization: `key=${serverKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as {
      failure?: number;
      results?: Array<{ error?: string }>;
    };
    if (!res.ok || body.failure) {
      console.error('[notify] FCM legacy device send failed', body);
      const err = body.results?.[0]?.error;
      if (isLegacyFcmNotRegisteredError(err)) {
        return finalizeDeviceSendOutcome(trimmed, {
          accepted: false,
          unregisteredDeviceToken: true,
        });
      }
      return false;
    }
    console.log('[notify] FCM legacy device ok type=', data.type);
    return true;
  }

  if (!projectId || !process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    console.warn('[notify] FCM device not sent — set FCM_SERVER_KEY or FIREBASE_* env vars');
    return false;
  }

  const accessToken = await getGoogleAccessToken(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (!accessToken) {
    console.warn('[notify] FCM device not sent — could not obtain Google access token');
    return false;
  }

  const stringData = buildStringData(data);
  const display = buildDisplayNotification(data);

  const message: Record<string, unknown> = options?.dataOnly
    ? {
        token: trimmed,
        data: stringData,
        android: { priority: 'HIGH', ttl: '0s' },
        apns: {
          headers: {
            'apns-priority': '10',
            'apns-push-type': 'background',
          },
          payload: {
            aps: {
              'content-available': 1,
              sound: 'notification.mp3',
            },
          },
        },
      }
    : {
        token: trimmed,
        data: stringData,
        notification: display.notification,
        android: display.android,
        apns: display.apns,
      };

  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error('[notify] FCM device HTTP v1 failed', res.status, body.slice(0, 500));
    if (parseHttpV1Unregistered(body)) {
      return finalizeDeviceSendOutcome(trimmed, {
        accepted: false,
        unregisteredDeviceToken: true,
      });
    }
    return false;
  }
  console.log('[notify] FCM device HTTP v1 ok type=', data.type);
  return true;
}

export type FcmAcceptanceResult = { accepted: boolean; reason?: string };

export function isFcmCredentialsConfigured(): boolean {
  return (
    isFirebaseReady ||
    Boolean(process.env.FCM_SERVER_KEY?.trim()) ||
    Boolean(
      process.env.FIREBASE_PROJECT_ID?.trim() &&
        process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim()
    )
  );
}

/** Redact FCM registration tokens for API responses and logs. */
export function maskFcmToken(token: string | null | undefined): string | null {
  if (!token?.trim()) return null;
  const t = token.trim();
  if (t.length <= 12) return '***';
  return `${t.slice(0, 8)}…${t.slice(-6)} (${t.length} chars)`;
}

function fcmCredentialsConfigured(): boolean {
  return isFcmCredentialsConfigured();
}

function rejectionReason(accepted: boolean): FcmAcceptanceResult {
  if (accepted) return { accepted: true };
  if (!fcmCredentialsConfigured()) {
    return { accepted: false, reason: 'fcm_not_configured' };
  }
  return { accepted: false, reason: 'fcm_rejected' };
}

/** Device send with explicit acceptance outcome (operational dispatch — not legacy notify helpers). */
export async function trySendFcmToDevice(
  token: string,
  data: FcmPushData,
  options?: FcmSendOptions
): Promise<FcmAcceptanceResult> {
  if (!token?.trim()) {
    return { accepted: false, reason: 'empty_token' };
  }
  const accepted = await sendFcmToDevice(token, data, options);
  return rejectionReason(accepted);
}

/** Topic send with explicit acceptance outcome (operational dispatch — not legacy notify helpers). */
export async function trySendFcmToTopic(
  topic: string,
  data: FcmPushData,
  options?: FcmSendOptions
): Promise<FcmAcceptanceResult> {
  if (!topic?.trim()) {
    return { accepted: false, reason: 'empty_topic' };
  }
  const accepted = await sendFcmToTopic(topic, data, options);
  return rejectionReason(accepted);
}

/** Firebase topic — mirrors PHP `send_push_notif_to_topic` (type = order_request, etc.). */
export async function sendFcmToTopic(
  topic: string,
  data: FcmPushData,
  options?: FcmSendOptions
): Promise<boolean> {
  if (!topic?.trim()) return false;

  const topicTrim = topic.trim();
  const adminOutcome = await sendViaFirebaseAdmin({ topic: topicTrim }, data, options);
  if (adminOutcome.accepted) return true;

  const serverKey = process.env.FCM_SERVER_KEY;
  const projectId = process.env.FIREBASE_PROJECT_ID;

  const imageUrl = fcmImageUrl(data);

  if (serverKey) {
    const legacyPayload: Record<string, unknown> = {
      to: `/topics/${topicTrim}`,
      priority: 'high',
      data: legacyDataPayload(data),
    };
    if (!options?.dataOnly) {
      legacyPayload.notification = {
        title: String(data.title),
        body: String(data.description),
        sound: 'notification.wav',
        ...(imageUrl ? { image: imageUrl } : {}),
      };
    }
    const res = await fetch('https://fcm.googleapis.com/fcm/send', {
      method: 'POST',
      headers: {
        Authorization: `key=${serverKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(legacyPayload),
    });
    const topicBody = await res.json().catch(() => ({}));
    if (!res.ok || (topicBody as { failure?: number }).failure) {
      console.error('[notify] FCM legacy topic send failed', topicBody);
      return false;
    }
    return true;
  }

  if (!projectId || !process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    console.warn(
      `[notify] FCM topic not sent — set FCM_SERVER_KEY or FIREBASE_* env vars (topic=${topic.trim()})`
    );
    return false;
  }

  const accessToken = await getGoogleAccessToken(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (!accessToken) {
    console.warn(`[notify] FCM topic not sent — Google access token failed (topic=${topic.trim()})`);
    return false;
  }

  const stringData = buildStringData(data);
  const display = buildDisplayNotification(data);

  const message: Record<string, unknown> = options?.dataOnly
    ? {
        topic: topicTrim,
        data: stringData,
        android: { priority: 'HIGH', ttl: '0s' },
        apns: {
          headers: {
            'apns-priority': '10',
            'apns-push-type': 'background',
          },
          payload: {
            aps: {
              'content-available': 1,
              sound: 'notification.mp3',
            },
          },
        },
      }
    : {
        topic: topicTrim,
        data: stringData,
        notification: display.notification,
        android: display.android,
        apns: display.apns,
      };

  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(
      `[notify] FCM topic HTTP v1 failed topic=${topicTrim}`,
      res.status,
      body.slice(0, 500)
    );
    return false;
  }
  return true;
}
