import express from 'express';
import {
  adminAddWalletFund,
  adminLoyaltyReport,
  adminWalletReport,
  createAdminWalletBonus,
  deleteAdminWalletBonus,
  listAdminCustomers,
  listAdminSubscribers,
  listAdminWalletBonuses,
  selectAdminCustomers,
  updateAdminCustomerStatus,
  updateAdminWalletBonusStatus,
} from '../../controllers/admin/customers';
import {
  bulkCreditCustomers,
  creditCustomerWallet,
  debitCustomerWallet,
  getCustomerWallet,
  previewBulkCredit,
} from '../../controllers/admin/customerWallet';
import {
  createWalletGiftCode,
  getWalletGiftCode,
  listWalletGiftCodeRedemptions,
  listWalletGiftCodes,
  updateWalletGiftCodeStatus,
} from '../../controllers/admin/walletGiftCodes';
import { verifyAdmin } from '../../middlewares/verifyAdmin';
import { verifySuperAdmin } from '../../middlewares/verifySuperAdmin';

const router = express.Router();
router.use(verifyAdmin);

router.get('/list', listAdminCustomers);
router.get('/select', selectAdminCustomers);
router.patch('/status/:id', updateAdminCustomerStatus);
router.get('/subscribers/list', listAdminSubscribers);
// Anything that changes wallet money is limited to super admins.
router.post('/wallet/add-fund', verifySuperAdmin, adminAddWalletFund);
router.post('/wallet/bulk-credit/preview', verifySuperAdmin, previewBulkCredit);
router.post('/wallet/bulk-credit', verifySuperAdmin, bulkCreditCustomers);
router.get('/:id/wallet', getCustomerWallet);
router.post('/:id/wallet/credit', verifySuperAdmin, creditCustomerWallet);
router.post('/:id/wallet/debit', verifySuperAdmin, debitCustomerWallet);
router.get('/wallet/report', adminWalletReport);
router.get('/loyalty/report', adminLoyaltyReport);
router.get('/wallet/bonuses', listAdminWalletBonuses);
router.post('/wallet/bonuses', verifySuperAdmin, createAdminWalletBonus);
router.patch('/wallet/bonuses/:id/status', verifySuperAdmin, updateAdminWalletBonusStatus);
router.delete('/wallet/bonuses/:id', verifySuperAdmin, deleteAdminWalletBonus);

// Codes are spendable, so even reading them is limited to super admins.
router.get('/wallet/gift-codes', verifySuperAdmin, listWalletGiftCodes);
router.post('/wallet/gift-codes', verifySuperAdmin, createWalletGiftCode);
router.get('/wallet/gift-codes/:id', verifySuperAdmin, getWalletGiftCode);
router.get('/wallet/gift-codes/:id/redemptions', verifySuperAdmin, listWalletGiftCodeRedemptions);
router.patch('/wallet/gift-codes/:id/status', verifySuperAdmin, updateWalletGiftCodeStatus);

export default router;
