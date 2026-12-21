import express from 'express';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import {
  adminRecoverStuckPayment,
  listHypFinancialExceptions,
  listPaymentDispatchAlerts,
  listPaymentReliabilityAudit,
  listUnresolvedPayments,
  listNativeWalletUnresolvedAttempts,
  adminResolveNativeWalletAttempt,
  resolvePaymentDispatchAlert,
  retryOrderFulfillment,
} from '../../controllers/admin/paymentReliability';

const router = express.Router();

router.use(verifyAdmin);

router.get('/dispatch-alerts', listPaymentDispatchAlerts);
router.post('/dispatch-alerts/:alertId/resolve', resolvePaymentDispatchAlert);
router.post('/orders/:orderId/retry-fulfillment', retryOrderFulfillment);
router.get('/financial-exceptions', listHypFinancialExceptions);
router.get('/unresolved-payments', listUnresolvedPayments);
router.get('/audit-log', listPaymentReliabilityAudit);
router.post('/recover-stuck-payment', adminRecoverStuckPayment);
router.get('/native-wallet-unresolved', listNativeWalletUnresolvedAttempts);
router.post('/native-wallet-resolve', adminResolveNativeWalletAttempt);

export default router;