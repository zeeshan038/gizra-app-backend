import express from 'express';
import {
  twilioWhatsappInboundWebhook,
  twilioWhatsappStatusWebhook,
} from '../../controllers/webhooks/twilioWhatsapp';
import { twilioVoiceStatusWebhook } from '../../controllers/webhooks/twilioVoice';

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
router.post(
  '/voice/status',
  express.urlencoded({ extended: false }),
  twilioVoiceStatusWebhook
);

export default router;
