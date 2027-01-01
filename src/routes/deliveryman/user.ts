import express from 'express';
import {
  changePassword,
  forgotPassword,
  login,
  sendLoginOtp,
  verifyLoginOtp,
  register,
  resetPassword,
  verifyPasswordOtp,
  whoami,
  updateFcmToken,
} from '../../controllers/deliveryman/User';
import { listDeliveryManZones } from '../../controllers/deliveryman/Zone';
import { deleteNotification, getNotifications } from '../../controllers/deliveryman/notification';
import { toggleDeliveryManPushNotification } from '../../controllers/notifications/togglePushNotification';
import { activeStatus, getProfile, updateProfile } from '../../controllers/deliveryman/Profile';
import { getHome } from '../../controllers/deliveryman/Home';
import { getEarnings } from '../../controllers/deliveryman/earnings';
import {
  cancelDeliveryManWithdraw,
  getDeliveryManWallet,
  getDeliveryManWithdrawMethodOptions,
  requestDeliveryManWithdraw,
} from '../../controllers/deliveryman/Wallet';
import { verifyDeliveryMan } from '../../middlewares/verifyDeliveryMan';
import {
  getWeeklyTarget,
  postWeeklyTargetExplanation,
} from '../../controllers/deliveryman/weeklyTarget';
import { getMonthlyLeaderboard } from '../../controllers/deliveryman/monthlyLeaderboard';
import { getDriverGoalRewards, getDriverGoals } from '../../controllers/deliveryman/goals';
import {
  getWeeklyHighlights,
  postWeeklyHighlightAck,
} from '../../controllers/deliveryman/weeklyHighlights';

const router = express.Router();

router.get('/zones', listDeliveryManZones);
router.post('/login', login);
router.post('/login/send-otp', sendLoginOtp);
router.post('/login/verify-otp', verifyLoginOtp);
router.post('/register', register);
router.post('/password/forgot', forgotPassword);
router.post('/password/verify-otp', verifyPasswordOtp);
router.put('/password/reset', resetPassword);

router.use(verifyDeliveryMan);
router.put('/password/change', changePassword);
router.get('/home', getHome);
router.get('/weekly-target', getWeeklyTarget);
router.post('/weekly-target/explanation', postWeeklyTargetExplanation);
router.get('/leaderboard/monthly', getMonthlyLeaderboard);
router.get('/goals', getDriverGoals);
router.get('/goals/rewards', getDriverGoalRewards);
router.get('/highlights/weekly', getWeeklyHighlights);
router.post('/highlights/weekly/:id/acknowledge', postWeeklyHighlightAck);
router.get('/earnings', getEarnings);
router.get('/wallet', getDeliveryManWallet);
router.get('/wallet/withdraw-method-options', getDeliveryManWithdrawMethodOptions);
router.post('/wallet/withdraw-request', requestDeliveryManWithdraw);
router.delete('/wallet/withdraw-request/:id', cancelDeliveryManWithdraw);
router.get('/whoami', whoami);
router.get('/profile', getProfile);
router.put('/profile', updateProfile);
router.put('/update-profile', updateProfile);
router.put('/profile/status', activeStatus);
router.put('/fcm-token', updateFcmToken);
router.get('/notifications', getNotifications);
router.put('/notifications/toggle', toggleDeliveryManPushNotification);
router.delete('/notifications/:id', deleteNotification);

export default router;
