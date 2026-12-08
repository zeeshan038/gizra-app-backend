import prisma from '../../config/database';

export const ROLLOUT_EXCLUDED_OUTBOX_STATUS = 'rollout_excluded';
export const ROLLOUT_EXCLUDED_LAST_ERROR = 'notification_outbox_rollout_cutoff';

/**
 * Closes a pending outbox row without sending notifications (historical / pre-cutoff orders).
 * Does not delete the row; stamps channel columns so replay workers skip dispatch legs.
 */
export async function closeOutboxForRolloutExclusion(orderId: string): Promise<void> {
  const now = new Date();
  await prisma.$executeRaw`
    UPDATE order_fulfillment_outbox
    SET status = ${ROLLOUT_EXCLUDED_OUTBOX_STATUS},
        completed_at = ${now},
        notify_socket_at = COALESCE(notify_socket_at, ${now}),
        notify_fcm_at = COALESCE(notify_fcm_at, ${now}),
        notify_customer_order_at = COALESCE(notify_customer_order_at, ${now}),
        notify_whatsapp_at = COALESCE(notify_whatsapp_at, ${now}),
        notify_whatsapp_restaurant_at = COALESCE(notify_whatsapp_restaurant_at, ${now}),
        notify_whatsapp_admin_at = COALESCE(notify_whatsapp_admin_at, ${now}),
        pos_enqueued_at = COALESCE(pos_enqueued_at, ${now}),
        notify_restaurant_at = COALESCE(notify_restaurant_at, ${now}),
        claim_owner = NULL,
        claim_until = NULL,
        last_error = ${ROLLOUT_EXCLUDED_LAST_ERROR},
        updated_at = ${now}
    WHERE order_id = CAST(${orderId} AS numeric)
      AND status = 'pending'
  `;
}