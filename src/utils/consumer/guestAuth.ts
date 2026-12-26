import { getJwtSecret } from '../config/jwtSecret';
import jwt from 'jsonwebtoken';

/** Guest session JWT — use as Bearer on cart/order; not valid for profile/whoami. */
export function issueGuestJwt(guestId: bigint): string {
  return jwt.sign(
    {
      id: guestId.toString(),
      role: 'guest',
    },
    getJwtSecret(),
    { expiresIn: '365d' }
  );
}
