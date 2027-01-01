import prisma from '../../../config/database';
import { FcmPushData, sendFcmToDevice } from '../../notifications/fcm';
import { persistUserNotification } from '../../notifications/persistUserNotification';
import { isRecipientPushOn } from '../../notifications/pushNotificationPreference';
import { GOAL_GRANT_STATUS } from './constants';

/**
 * One notification per driver, goal and period. The grant is claimed before sending, so several
 * servers (or a reward revoked and earned again) cannot notify twice.
 */
export async function notifyGoalAchievements(): Promise<void> {
  const grants = await prisma.dm_goal_reward_grants.findMany({
    where: {
      achievement_notified_at: null,
      status: { in: [GOAL_GRANT_STATUS.pending, GOAL_GRANT_STATUS.approved] },
    },
    include: { goal: { select: { name: true } } },
    orderBy: { id: 'asc' },
    take: 100,
  });

  for (const grant of grants) {
    const claimed = await prisma.dm_goal_reward_grants.updateMany({
      where: { id: grant.id, achievement_notified_at: null },
      data: { achievement_notified_at: new Date() },
    });
    if (claimed.count !== 1) continue;

    const reward =
      grant.reward_type === 'cash'
        ? `₪${grant.reward_amount_nis?.toFixed(2)}`
        : grant.reward_title ?? 'your reward';
    const payload: FcmPushData = {
      title: 'Goal achieved',
      description: `You reached "${grant.goal.name}". Your reward (${reward}) will be reviewed after the period ends.`,
      type: 'driver_goal_achieved',
    };

    try {
      const deliveryManId = Number(grant.delivery_man_id);
      await persistUserNotification({ delivery_man_id: deliveryManId }, payload);
      const dm = await prisma.delivery_men.findUnique({
        where: { id: grant.delivery_man_id },
        select: { fcm_token: true, is_notification_on: true },
      });
      if (dm?.fcm_token?.trim() && isRecipientPushOn(dm.is_notification_on)) {
        await sendFcmToDevice(dm.fcm_token, payload);
      }
    } catch (e) {
      console.error('[dm-goals] achievement notification failed', grant.id.toString(), e);
    }
  }
}
