import express from 'express';
import {
  posApplyTemporaryPause,
  posCancelTemporaryPause,
  posGetTemporaryPause,
} from '../../controllers/pos/restaurant';
import { verifyPosPartner } from '../../middlewares/verifyPosPartner';

const router = express.Router();

router.use(verifyPosPartner);

router.get('/temporary-pause', posGetTemporaryPause);
router.post('/temporary-pause', posApplyTemporaryPause);
router.delete('/temporary-pause', posCancelTemporaryPause);

export default router;
