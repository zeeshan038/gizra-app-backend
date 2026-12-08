import { Request, Response } from 'express';
import prisma from '../../config/database';
import { maskFcmToken } from '../../utils/notifications/fcm';
import {
  isVendorNewOrderPushEnabled,
  isVendorPushEnabled,
} from '../../utils/notifications/notificationSettings';
import { isRecipientPushOn } from '../../utils/notifications/pushNotificationPreference';
import {
  runVendorTestPushFcm,
  vendorTestPushMeta,
} from '../../utils/notifications/vendorTestPushFcm';
import { getVendorFcmSubscribeTopics } from '../../utils/vendor/pushTopics';
import { getVendorContext } from '../../utils/vendor/context';

/**
 * @Description Send a test new-order FCM to this vendor (device + restaurant topic) and return diagnostics.
 * @Route POST /api/vendor/notifications/test-push
 * @Access Private (Vendor)
 */
export const testVendorPush = async (req: Request, res: Response): Promise<any> => {
  const ctx = getVendorContext(req);
  if (!ctx) {
    return res.status(403).json({ status: false, msg: 'Restaurant context not found for vendor' });
  }

  const vendor = await prisma.vendors.findUnique({
    where: { id: BigInt(ctx.vendorId) },
    select: {
      firebase_token: true,
      fcm_token_web: true,
      is_notification_on: true,
    },
  });
  if (!vendor) {
    return res.status(404).json({ status: false, msg: 'Vendor not found' });
  }

  const strictRestaurantGate = await isVendorPushEnabled(
    ctx.restaurantId,
    'restaurant_order_notification'
  );
  const platformRestaurantPush = await isVendorNewOrderPushEnabled();
  const blockReason = !strictRestaurantGate
    ? 'admin per-restaurant notification row (informational — new_order FCM ignores this)'
    : !platformRestaurantPush
      ? 'admin platform restaurant_order_notification off (informational — new_order FCM ignores this)'
      : null;
  const recipientOn = isRecipientPushOn(vendor.is_notification_on);
  const fcmTopics = getVendorFcmSubscribeTopics(ctx.restaurantId);
  const meta = vendorTestPushMeta();

  const baseData = {
    firebase_ready: meta.firebase_ready,
    fcm_configured: meta.fcm_configured,
    firebase_acceptance_note: meta.firebase_acceptance_note,
    push_enabled: true,
    recipient_notification_on: recipientOn,
    block_reason: blockReason,
    firebase_token: maskFcmToken(vendor.firebase_token),
    fcm_token_web: maskFcmToken(vendor.fcm_token_web),
    fcm_topics: fcmTopics,
  };

  if (!recipientOn) {
    return res.status(200).json({
      status: true,
      msg: 'Vendor push toggle off — enable notifications on the POS profile',
      data: {
        ...baseData,
        delivery: { device: 'skipped', topic: 'skipped' },
        fcm_test: {
          firebase_accepted: false,
          delivery_via: 'intentional_skip',
          reason: 'vendor_push_disabled',
        },
      },
    });
  }

  try {
    const result = await runVendorTestPushFcm({
      restaurantId: ctx.restaurantId,
      recipientPushOn: recipientOn,
      targets: {
        firebase_token: vendor.firebase_token,
        fcm_token_web: vendor.fcm_token_web,
      },
    });

    console.log(
      `[vendor-test-push] restaurant=${ctx.restaurantId} vendor=${ctx.vendorId} ` +
        `topic=${result.topic} firebase_accepted=${result.firebaseAccepted} ` +
        `delivery_via=${result.diagnostics.deliveryVia} ` +
        `devices=${result.diagnostics.deviceAcceptedCount}/${result.diagnostics.deviceAttemptedCount} ` +
        `topic_ok=${result.diagnostics.topicAccepted} ` +
        `tokens=${result.devices.map((d) => `${d.slot}:${d.token_masked}`).join(',') || 'none'}`
    );

    const fcmTest = {
      firebase_accepted: result.firebaseAccepted,
      delivery_via: result.diagnostics.deliveryVia,
      topic: result.topicResult,
      devices: result.devices,
      topic_reason: result.diagnostics.topicReason,
      dispatch_reason: result.dispatchReason,
    };

    if (!result.firebaseAccepted) {
      const reason =
        result.dispatchReason ??
        (meta.fcm_configured ? 'fcm_not_accepted' : 'fcm_not_configured');
      return res.status(503).json({
        status: false,
        msg: meta.fcm_configured
          ? `Firebase did not accept the test push (${reason}) — check tokens and FCM subscription`
          : 'FCM is not configured on the server',
        data: {
          ...baseData,
          delivery: result.legacyDelivery,
          fcm_test: fcmTest,
        },
      });
    }

    return res.status(200).json({
      status: true,
      msg: 'Firebase accepted the test push — check the device notification tray (delivery not guaranteed)',
      data: {
        ...baseData,
        delivery: result.legacyDelivery,
        fcm_test: fcmTest,
      },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'FCM send failed';
    return res.status(503).json({
      status: false,
      msg,
      data: {
        ...baseData,
        delivery: { device: 'error', topic: 'error' },
      },
    });
  }
};