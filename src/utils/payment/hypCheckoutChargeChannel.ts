import { Prisma } from '@prisma/client';
import prisma from '../../config/database';
import { parsePaymentAdditionalData } from './checkoutPayment';
import type { PaymentRequestRow } from './paymentRequestRepository';

export type HypChargeChannel = 'hosted' | 'native_wallet';

const CHANNEL_KEY = 'hyp_charge_channel';
const CHANNEL_AT_KEY = 'hyp_charge_channel_at';

export function readHypChargeChannel(payment: PaymentRequestRow): HypChargeChannel | null {
  const data = parsePaymentAdditionalData(payment);
  const raw = data[CHANNEL_KEY];
  if (raw === 'hosted' || raw === 'native_wallet') return raw;
  return null;
}

function mergeAdditionalData(
  existing: string | null,
  patch: Record<string, unknown>
): string {
  const base = existing ? parsePaymentAdditionalData({ additional_data: existing } as PaymentRequestRow) : {};
  return JSON.stringify({ ...base, ...patch });
}

export type ReserveChargeChannelResult =
  | { ok: true; channel: HypChargeChannel }
  | { ok: false; reason: 'paid' | 'channel_busy'; message: string; busyChannel?: HypChargeChannel };

export async function reserveHypChargeChannelInTx(
  tx: Prisma.TransactionClient,
  paymentRequestId: string,
  channel: HypChargeChannel
): Promise<ReserveChargeChannelResult> {
  const rows = await tx.$queryRaw<
    Array<{ is_paid: boolean; additional_data: string | null }>
  >`
    SELECT is_paid, additional_data FROM payment_requests
    WHERE id = ${paymentRequestId} FOR UPDATE
  `;
  const row = rows[0];
  if (!row) {
    return { ok: false, reason: 'channel_busy', message: 'Payment not found' };
  }
  if (row.is_paid) {
    return { ok: false, reason: 'paid', message: 'Payment already completed' };
  }

  const current = row.additional_data
    ? (parsePaymentAdditionalData({ additional_data: row.additional_data } as PaymentRequestRow)[
        CHANNEL_KEY
      ] as HypChargeChannel | undefined)
    : undefined;

  if (current && current !== channel) {
    return {
      ok: false,
      reason: 'channel_busy',
      message: `Another payment method is already in progress (${current})`,
      busyChannel: current,
    };
  }

  if (!current) {
    const now = new Date().toISOString();
    const additional_data = mergeAdditionalData(row.additional_data, {
      [CHANNEL_KEY]: channel,
      [CHANNEL_AT_KEY]: now,
    });
    await tx.$executeRaw`
      UPDATE payment_requests
      SET additional_data = ${additional_data}, updated_at = NOW()
      WHERE id = ${paymentRequestId}
    `;
  }

  return { ok: true, channel };
}

export async function clearHypChargeChannel(paymentRequestId: string): Promise<void> {
  const payment = await prisma.$queryRaw<Array<{ additional_data: string | null }>>`
    SELECT additional_data FROM payment_requests WHERE id = ${paymentRequestId} LIMIT 1
  `;
  const existing = payment[0]?.additional_data ?? null;
  if (!existing) return;
  const data = parsePaymentAdditionalData({ additional_data: existing } as PaymentRequestRow);
  if (!data[CHANNEL_KEY]) return;
  delete data[CHANNEL_KEY];
  delete data[CHANNEL_AT_KEY];
  await prisma.$executeRaw`
    UPDATE payment_requests SET additional_data = ${JSON.stringify(data)}, updated_at = NOW()
    WHERE id = ${paymentRequestId}
  `;
}