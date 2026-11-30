import express from 'express';
import {
  twilioWhatsappInboundWebhook,
  twilioWhatsappStatusWebhook,
} from '../../controllers/webhooks/twilioWhatsapp';

const router = express.Router();

// Twilio posts application/x-www-form-urlencoded
router.post(
  '/whatsapp/status',
  express.urlencoded({ extended: false }),
  twilioWhatsappStatusWebhook
);
router.post(
  '/whatsapp/inbound',
  express.urlencoded({ extended: false }),
  twilioWhatsappInboundWebhook
);

export default router;
