import { Request, Response } from 'express';
import {
  PhoneOtpResult,
  sendPhoneVerificationOtp,
  verifyPhoneOtp,
} from '../../utils/consumer/phoneVerification';

function reply(res: Response, result: PhoneOtpResult, success: string) {
  if (result.ok) return res.status(200).json({ status: true, msg: success });
  const { status, code, msg, resend_after_seconds } = result;
  return res.status(status).json({ status: false, code, msg, resend_after_seconds });
}

/** @Route POST /api/consumer/phone/send-otp */
export const sendProfilePhoneOtp = async (req: Request, res: Response): Promise<any> => {
  try {
    const result = await sendPhoneVerificationOtp(Number((req as any).user.id));
    return reply(res, result, 'Code sent');
  } catch (e) {
    console.error('[consumer/phone-send-otp]', e);
    return res.status(503).json({ status: false, msg: 'Could not send the code. Please try again.' });
  }
};

/** @Route POST /api/consumer/phone/verify-otp */
export const verifyProfilePhoneOtp = async (req: Request, res: Response): Promise<any> => {
  const otp = String(req.body?.otp ?? '').trim();
  if (!/^\d{6}$/.test(otp)) {
    return res.status(400).json({ status: false, code: 'invalid_otp', msg: 'Enter the 6-digit code' });
  }
  try {
    const result = await verifyPhoneOtp(Number((req as any).user.id), otp);
    return reply(res, result, 'Phone verified');
  } catch (e) {
    console.error('[consumer/phone-verify-otp]', e);
    return res.status(503).json({ status: false, msg: 'Verification failed. Please try again.' });
  }
};
