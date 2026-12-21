import express from 'express';
import {
  hyperPayCheckout,
  hyperPayFailed,
  hyperPaySuccess,
  hyperPayWebhook,
} from '../../controllers/payment/HyperPayController';
import { hyperPayEmbed } from '../../controllers/payment/HyperPayEmbedController';
import { hyperPayEmbedDevLauncher } from '../../controllers/payment/HyperPayEmbedDevLauncher';

const router = express.Router();

router.get('/pay', hyperPayCheckout);
router.get('/embed', hyperPayEmbed);
router.all('/success', hyperPaySuccess);
router.all('/failed', hyperPayFailed);
router.all('/notify', hyperPayWebhook);

if (process.env.NODE_ENV !== 'production' && process.env.HYP_EMBED_DEV_LAUNCHER === '1') {
  router.get('/embed-dev-launcher', hyperPayEmbedDevLauncher);
}

export default router;
