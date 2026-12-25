import prisma from '../../config/database';
import { confirmAndCompleteHyperPayPayment } from './confirmHyperPayPayment';
import { hyperPayLog, sanitizeHypParams } from './hyperPayLogger';
import { hypFinancialSuccessCCodes } from './hypPaymentValidation';
import { NATIVE_WALLET_IN_PROGRESS_STALE_MS } from './hypNativeWalletAttempt';
import { getNativeWalletHypMasof } from './hypNativeWalletConfig';
import { recordWalletTopUpManualReview, recoverPaidWalletTopUp } from './hypWalletTopUpCommit';
import { findPaymentRequestById } from './paymentRequestRepository';
import { Prisma } from '@prisma/client';

/** How long an unverifiable callback is retried before staff must look at it. */
const VERIFY_RETRY_WINDOW_MS = 60 * 60 * 1000;

/** Payment recorded as paid, but no wallet credit in the ledger. */
async function recoverPaidUncredited(limit: number): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT pr.id::text AS id
    FROM payment_requests pr
    WHERE pr.attribute = 'wallet_payments'
      AND pr.is_paid = true
      AND pr.updated_at >= NOW() - INTERVAL '30 days'
      AND NOT EXISTS (
        SELECT 1 FROM wallet_ledger_idempotency l
        WHERE l.idempotency_key = 'credit:add_fund:wallet_payment:' || pr.attribute_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM hyp_payment_financial_exceptions x
        WHERE x.payment_request_id = pr.id AND x.exception_type = 'manual_review_required'
      )
    ORDER BY pr.updated_at ASC
    LIMIT ${limit}
  `;
  for (const row of rows) {
    try {
      hyperPayLog('reconcile_paid_wallet_top_up', { payment_id: row.id });
      await recoverPaidWalletTopUp(row.id.trim());
    } catch (e) {
      hyperPayLog('reconcile_paid_wallet_top_up_failed', {
        payment_id: row.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/**
 * HYP reported success but the confirmation never finished. The stored callback is
 * verified with HYP again before anything is credited.
 */
async function recoverInterruptedConfirmations(limit: number): Promise<void> {
  const rows = await prisma.$queryRaw<
    Array<{
      payment_id: string;
      hyp_transaction_id: string;
      payload_json: string;
      created_at: Date;
    }>
  >`
    SELECT * FROM (
      SELECT DISTINCT ON (e.payment_request_id, e.hyp_transaction_id)
        e.payment_request_id::text AS payment_id, e.hyp_transaction_id,
        e.payload_json, e.created_at
      FROM hyp_payment_events e
      INNER JOIN payment_requests pr ON pr.id = e.payment_request_id
      WHERE pr.attribute = 'wallet_payments'
        AND pr.is_paid = false
        AND e.source IN ('notify', 'success')
        AND e.ccode IN (${Prisma.join([...hypFinancialSuccessCCodes()])})
        AND e.hyp_transaction_id IS NOT NULL
        AND e.payload_json IS NOT NULL
        AND e.created_at >= NOW() - INTERVAL '30 days'
        AND NOT EXISTS (
          SELECT 1 FROM hyp_payment_financial_exceptions x
          WHERE x.payment_request_id = pr.id
            AND x.gateway_transaction_id = e.hyp_transaction_id
            AND x.exception_type = 'manual_review_required'
        )
      ORDER BY e.payment_request_id, e.hyp_transaction_id, e.created_at DESC
    ) pending
    ORDER BY created_at ASC
    LIMIT ${limit}
  `;

  for (const row of rows) {
    const paymentId = row.payment_id.trim();
    try {
      const payment = await findPaymentRequestById(paymentId);
      if (!payment || payment.is_paid) continue;

      // Audit rows redact the signature; the full value is kept on the payment request.
      const params = JSON.parse(row.payload_json) as Record<string, unknown>;
      const sign = payment.gateway_callback_url;
      const signMatches =
        sign != null && sanitizeHypParams({ Sign: sign }).Sign === params.Sign;

      if (signMatches) {
        const result = await confirmAndCompleteHyperPayPayment({
          paymentRequestId: paymentId,
          hypParams: { ...params, Sign: sign },
          source: 'reconcile',
        });
        hyperPayLog('reconcile_unconfirmed_wallet_top_up', {
          payment_id: paymentId,
          outcome: result.ok ? result.status : result.message,
        });
        if (result.ok && result.status === 'paid') continue;
      }

      if (Date.now() - row.created_at.getTime() > VERIFY_RETRY_WINDOW_MS) {
        await recordWalletTopUpManualReview(
          payment,
          row.hyp_transaction_id,
          'HYP reported success but the payment could not be verified'
        );
      }
    } catch (e) {
      // Network or database problem: leave it for the next tick.
      hyperPayLog('reconcile_unconfirmed_wallet_top_up_failed', {
        payment_id: paymentId,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/** Apple Pay / Google Pay charge approved by HYP, but the wallet credit did not finish. */
async function recoverNativeCharges(limit: number): Promise<void> {
  const rows = await prisma.$queryRaw<Array<{ payment_id: string; payload_json: string }>>`
    SELECT e.payment_request_id::text AS payment_id, e.payload_json
    FROM hyp_payment_events e
    INNER JOIN payment_requests pr ON pr.id = e.payment_request_id
    WHERE pr.attribute = 'wallet_payments'
      AND pr.is_paid = false
      AND e.source = 'native_wallet'
      AND e.processed_at IS NULL
      AND e.created_at >= NOW() - INTERVAL '30 days'
      AND NOT EXISTS (
        SELECT 1 FROM hyp_payment_financial_exceptions x
        WHERE x.payment_request_id = pr.id
          AND x.gateway_transaction_id = e.hyp_transaction_id
          AND x.exception_type = 'manual_review_required'
      )
    ORDER BY e.created_at ASC
    LIMIT ${limit}
  `;
  for (const row of rows) {
    const paymentId = row.payment_id.trim();
    try {
      const result = await confirmAndCompleteHyperPayPayment({
        paymentRequestId: paymentId,
        hypParams: JSON.parse(row.payload_json),
        source: 'native_wallet',
        skipGatewayVerify: true, // Already validated when HYP answered the charge.
        expectedMasof: getNativeWalletHypMasof(),
      });
      hyperPayLog('reconcile_native_top_up', {
        payment_id: paymentId,
        outcome: result.ok ? result.status : result.message,
      });
    } catch (e) {
      hyperPayLog('reconcile_native_top_up_failed', {
        payment_id: paymentId,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/** The server stopped during a charge: the outcome is unknown, so staff must check with HYP. */
async function flagStalledNativeAttempts(): Promise<void> {
  const cutoff = new Date(Date.now() - NATIVE_WALLET_IN_PROGRESS_STALE_MS);
  await prisma.$executeRaw`
    UPDATE hyp_native_wallet_attempts a
    SET attempt_status = 'unresolved',
        last_error = 'Stalled during charge; outcome unknown',
        updated_at = NOW()
    FROM payment_requests pr
    WHERE pr.id = a.payment_request_id
      AND pr.attribute = 'wallet_payments'
      AND a.attempt_status = 'in_progress'
      AND a.created_at < ${cutoff}
  `;
}

export async function reconcileWalletTopUps(limit = 20): Promise<void> {
  await recoverPaidUncredited(limit);
  await recoverInterruptedConfirmations(limit);
  await recoverNativeCharges(limit);
  await flagStalledNativeAttempts();
}
