/**
 * Tells a customer that an admin added money to their wallet. Call it only after the credit has
 * committed, and only for the request that applied it (`duplicate === false`), so a retry never
 * notifies twice. It never throws: nothing here can affect the wallet.
 */
import prisma from '../../config/database';
import { FcmPushData, sendFcmToDevice } from './fcm';
import { persistUserNotification } from './persistUserNotification';
import { isRecipientPushOn } from './pushNotificationPreference';

export const WALLET_CREDIT_NOTIFICATION_TYPE = 'wallet_credit';

/** Pushes in flight at once, so a bulk credit cannot flood FCM or the server. */
const PUSH_CONCURRENCY = 4;
const PUSH_TIMEOUT_MS = 15_000;

type Lang = 'en' | 'he' | 'ar';

const COPY: Record<
  Lang,
  { title: string; body: (amount: string) => string; validUntil: (date: string) => string }
> = {
  en: {
    title: 'Wallet credited',
    body: (amount) => `${amount} was added to your wallet.`,
    validUntil: (date) => `Valid until ${date}.`,
  },
  he: {
    title: 'הארנק שלך זוכה',
    body: (amount) => `${amount} נוספו לארנק שלך.`,
    validUntil: (date) => `בתוקף עד ${date}.`,
  },
  ar: {
    title: 'تمت إضافة رصيد إلى محفظتك',
    body: (amount) => `تمت إضافة ${amount} إلى محفظتك.`,
    validUntil: (date) => `صالح حتى ${date}.`,
  },
};

/** `iw` is the old code for Hebrew. Anything else, or nothing, is English. */
function resolveLang(value: string | null | undefined): Lang {
  const key = (value ?? '').trim().toLowerCase();
  if (key.startsWith('he') || key.startsWith('iw')) return 'he';
  if (key.startsWith('ar')) return 'ar';
  return 'en';
}

const queue: Array<() => Promise<unknown>> = [];
let active = 0;

function drain(): void {
  while (active < PUSH_CONCURRENCY && queue.length) {
    const send = queue.shift()!;
    active += 1;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Push timed out')), PUSH_TIMEOUT_MS);
    });
    void Promise.race([send(), timeout])
      .catch((e) => console.error('[notify] wallet credit push failed', e))
      .finally(() => {
        clearTimeout(timer);
        active -= 1;
        drain();
      });
  }
}

export type WalletCreditNotification = {
  customerId: number;
  amount: number;
  /** `wallet_transactions.id` of the credit. */
  walletTransactionId: bigint;
  expiresAt?: Date | null;
};

/** Saves the inbox entry, then queues the push without waiting for it. */
export async function notifyWalletCredit(input: WalletCreditNotification): Promise<void> {
  try {
    const user = await prisma.users.findUnique({
      where: { id: BigInt(input.customerId) },
      select: { cm_firebase_token: true, current_language_key: true, is_notification_on: true },
    });
    if (!user) return;

    const copy = COPY[resolveLang(user.current_language_key)];
    const amount = input.amount.toFixed(2);
    let description = copy.body(`₪${amount}`);
    if (input.expiresAt) {
      const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem' }).format(
        input.expiresAt
      );
      description += ` ${copy.validUntil(date)}`;
    }
    const data: FcmPushData = {
      title: copy.title,
      description,
      type: WALLET_CREDIT_NOTIFICATION_TYPE,
      wallet_transaction_id: input.walletTransactionId.toString(),
      amount,
      event_id: `${WALLET_CREDIT_NOTIFICATION_TYPE}:${input.walletTransactionId}`,
    };

    // A failed inbox write must not stop the push.
    try {
      await persistUserNotification({ user_id: input.customerId }, data);
    } catch (e) {
      console.error('[notify] failed to save wallet credit notification', e);
    }

    const token = user.cm_firebase_token?.trim();
    if (token && isRecipientPushOn(user.is_notification_on)) {
      queue.push(() => sendFcmToDevice(token, data));
      drain();
    }
  } catch (e) {
    console.error('[notify] wallet credit notification failed', input.customerId, e);
  }
}
