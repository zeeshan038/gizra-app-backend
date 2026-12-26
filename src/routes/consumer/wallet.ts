import express from 'express';
import { requireRegisteredConsumer, verifyConsumer } from '../../middlewares/verifyConsumer';
import {
  addWalletFund,
  listWalletBonuses,
  listWalletTransactions,
  payNativeTopUp,
  redeemWalletGiftCode,
  startNativeTopUp,
} from '../../controllers/consumer/Wallet';

const router = express.Router();

router.use(verifyConsumer, requireRegisteredConsumer);
router.get('/transactions', listWalletTransactions);
router.get('/bonuses', listWalletBonuses);
router.post('/add-fund', addWalletFund);
router.post('/native-top-up', startNativeTopUp);
router.post('/native-top-up/pay', payNativeTopUp);
router.post('/gift-codes/redeem', redeemWalletGiftCode);

export default router;
