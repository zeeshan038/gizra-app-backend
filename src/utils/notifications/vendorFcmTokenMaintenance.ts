import prisma from '../../config/database';
import { maskFcmToken } from './fcm';

/** Clear vendor token columns only when the stored value exactly matches (mobile or web). */
export async function clearVendorFcmTokenIfExactMatch(token: string): Promise<boolean> {
  const t = token.trim();
  if (!t) {
    return false;
  }

  const cleared = await prisma.$executeRaw`
    UPDATE vendors
    SET firebase_token = CASE WHEN firebase_token = ${t} THEN NULL ELSE firebase_token END,
        fcm_token_web = CASE WHEN fcm_token_web = ${t} THEN NULL ELSE fcm_token_web END,
        updated_at = NOW()
    WHERE firebase_token = ${t} OR fcm_token_web = ${t}
  `;

  if (Number(cleared) > 0) {
    console.warn(
      `[notify] cleared unregistered vendor FCM token ${maskFcmToken(t)} from vendors row`
    );
    return true;
  }
  return false;
}