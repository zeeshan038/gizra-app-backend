import express from 'express';
import {
  posGetDispatchDeliveryFee,
  posRequestDriver,
} from '../../controllers/pos/dispatch';
import { verifyPosPartner } from '../../middlewares/verifyPosPartner';

const router = express.Router();

router.use(verifyPosPartner);

router.get('/delivery-fee', posGetDispatchDeliveryFee);
router.post('/request-driver', posRequestDriver);

export default router;
