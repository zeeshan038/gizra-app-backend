import { Request, Response } from 'express';
import prisma from '../../config/database';
import { recoverStuckPaidPendingPaymentOrder } from '../../utils/payment/confirmHyperPayPayment';

async function auditAdminAction(params: {
  adminId: string;
  action: string;
  orderId?: string;
  paymentRequestId?: string;
  alertId?: number;
  detail?: string;
}): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO payment_reliability_admin_audit (
      admin_id, action, order_id, payment_request_id, alert_id, detail, created_at
    ) VALUES (
      ${params.adminId},
      ${params.action},
      ${params.orderId ?? null},
      ${params.paymentRequestId ?? null},
      ${params.alertId != null ? BigInt(params.alertId) : null},
      ${params.detail ?? null},
      NOW()
    )
  `;
}

export async function listPaymentDispatchAlerts(req: Request, res: Response): Promise<void> {
  const status = String(req.query.status ?? 'open').trim();
  const limit = Math.min(Number(req.query.limit) || 50, 200);

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      order_id: string;
      payment_request_id: string | null;
      restaurant_id: string | null;
      payment_amount: number | null;
      dispatch_status: string;
      attempt_count: number | null;
      last_error: string | null;
      alert_type: string | null;
      resolved_at: Date | null;
      resolved_by: string | null;
      created_at: Date;
      updated_at: Date;
    }>
  >`
    SELECT id::text, order_id, payment_request_id, restaurant_id,
           payment_amount::float AS payment_amount, dispatch_status,
           attempt_count, last_error, alert_type, resolved_at, resolved_by,
           created_at, updated_at
    FROM payment_dispatch_admin_alerts
    WHERE dispatch_status = ${status}
    ORDER BY updated_at DESC
    LIMIT ${limit}
  `;

  res.status(200).json({ status: true, data: rows });
}

export async function resolvePaymentDispatchAlert(req: Request, res: Response): Promise<void> {
  const alertId = Number(req.params.alertId);
  if (!Number.isFinite(alertId) || alertId <= 0) {
    res.status(400).json({ status: false, msg: 'Invalid alert id' });
    return;
  }
  const adminId = req.user?.id != null ? String(req.user.id) : 'admin';
  const now = new Date();
  await prisma.$executeRaw`
    UPDATE payment_dispatch_admin_alerts
    SET dispatch_status = 'resolved',
        resolved_at = ${now},
        resolved_by = ${adminId},
        updated_at = ${now}
    WHERE id = ${BigInt(alertId)}
  `;
  await auditAdminAction({ adminId, action: 'resolve_alert', alertId, detail: 'manual_resolve' });
  res.status(200).json({ status: true, msg: 'Alert resolved' });
}

export async function retryOrderFulfillment(req: Request, res: Response): Promise<void> {
  const orderIdRaw = String(req.params.orderId ?? '').trim();
  if (!/^\d+$/.test(orderIdRaw)) {
    res.status(400).json({ status: false, msg: 'Invalid order_id' });
    return;
  }
  const rows = await prisma.$queryRaw<Array<{ payment_request_id: string }>>`
    SELECT payment_request_id FROM order_fulfillment_outbox WHERE order_id = ${orderIdRaw} LIMIT 1
  `;
  const paymentRequestId = rows[0]?.payment_request_id;
  if (!paymentRequestId) {
    res.status(404).json({ status: false, msg: 'No fulfillment outbox row for order' });
    return;
  }
  const { runFulfillmentOutboxOnce } = await import('../../utils/payment/orderFulfillmentOutbox');
  const adminId = req.user?.id != null ? String(req.user.id) : 'admin';
  await runFulfillmentOutboxOnce(BigInt(orderIdRaw), paymentRequestId);
  await auditAdminAction({
    adminId,
    action: 'retry_fulfillment',
    orderId: orderIdRaw,
    paymentRequestId,
  });
  res.status(200).json({ status: true, msg: 'Fulfillment retry queued' });
}

export async function listHypFinancialExceptions(req: Request, res: Response): Promise<void> {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      order_id: string | null;
      payment_request_id: string | null;
      gateway_transaction_id: string | null;
      exception_type: string;
      payment_amount: number | null;
      detail: string | null;
      created_at: Date;
    }>
  >`
    SELECT id::text, order_id, payment_request_id, gateway_transaction_id,
           exception_type, payment_amount::float AS payment_amount, detail, created_at
    FROM hyp_payment_financial_exceptions
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  res.status(200).json({ status: true, data: rows });
}

export async function adminRecoverStuckPayment(req: Request, res: Response): Promise<void> {
  const paymentRequestId = String(req.body?.payment_request_id ?? '').trim();
  if (!paymentRequestId) {
    res.status(400).json({ status: false, msg: 'payment_request_id required' });
    return;
  }
  const result = await recoverStuckPaidPendingPaymentOrder(paymentRequestId);
  const msg =
    !result.ok && 'message' in result
      ? result.message
      : result.ok
        ? 'Recovery attempted'
        : 'Recovery failed';
  const adminId = req.user?.id != null ? String(req.user.id) : 'admin';
  await auditAdminAction({
    adminId,
    action: 'recover_stuck_payment',
    paymentRequestId,
    detail: msg,
  });
  res.status(result.ok ? 200 : 400).json({
    status: result.ok,
    msg,
    data: result,
  });
}

export async function listUnresolvedPayments(req: Request, res: Response): Promise<void> {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const rows = await prisma.$queryRaw<
    Array<{
      payment_request_id: string;
      payer_id: string | null;
      payment_amount: number;
      attribute: string | null;
      attribute_id: string | null;
      updated_at: Date;
    }>
  >`
    SELECT pr.id AS payment_request_id, pr.payer_id, pr.payment_amount::float AS payment_amount,
           pr.attribute, pr.attribute_id, pr.updated_at
    FROM payment_requests pr
    LEFT JOIN hyp_payment_events e ON e.payment_request_id = pr.id AND e.processed_at IS NULL
    WHERE pr.is_paid = false
      AND pr.payment_method IN ('hyper_pay', 'hypay')
      AND pr.updated_at >= NOW() - INTERVAL '14 days'
      AND (
        e.id IS NOT NULL
        OR (pr.attribute = 'order' AND EXISTS (
          SELECT 1 FROM orders o
          WHERE o.id::text = pr.attribute_id AND o.order_status = 'pending_payment'
            AND o.updated_at < NOW() - INTERVAL '5 minutes'
        ))
      )
    ORDER BY pr.updated_at DESC
    LIMIT ${limit}
  `;
  res.status(200).json({ status: true, data: rows });
}

export async function listNativeWalletUnresolvedAttempts(
  req: Request,
  res: Response
): Promise<void> {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const { listUnresolvedNativeWalletAttempts } = await import(
    '../../utils/payment/hypNativeWalletAdminReconcile'
  );
  const rows = await listUnresolvedNativeWalletAttempts(limit);
  res.status(200).json({ status: true, data: rows });
}

export async function adminResolveNativeWalletAttempt(req: Request, res: Response): Promise<void> {
  const attemptIdRaw = String(req.body?.attempt_id ?? req.params.attemptId ?? '').trim();
  if (!/^\d+$/.test(attemptIdRaw)) {
    res.status(400).json({ status: false, msg: 'Valid attempt_id required' });
    return;
  }
  const resolution = String(req.body?.resolution ?? '').trim();
  const adminId = req.user?.id != null ? String(req.user.id) : 'admin';
  const isSuperAdmin = String(req.user?.role_id ?? '').trim() === '1';
  const detail = req.body?.detail != null ? String(req.body.detail) : undefined;
  const { adminResolveNativeWalletAttempt: resolveAttempt } = await import(
    '../../utils/payment/hypNativeWalletAdminReconcile'
  );

  const attemptId = BigInt(attemptIdRaw);
  const result =
    resolution === 'no_charge'
      ? await resolveAttempt({ attemptId, resolution: 'no_charge', adminId, isSuperAdmin, detail })
      : resolution === 'confirm_paid'
        ? await resolveAttempt({
            attemptId,
            resolution: 'confirm_paid',
            adminId,
            isSuperAdmin,
            hypTransactionId: String(req.body?.hyp_transaction_id ?? '').trim(),
            detail,
          })
        : { ok: false as const, httpStatus: 400, message: 'resolution must be no_charge or confirm_paid' };

  if (!result.ok) {
    res.status(result.httpStatus).json({ status: false, msg: result.message });
    return;
  }

  const paymentRequestId =
    String(req.body?.payment_request_id ?? '').trim() || undefined;
  await auditAdminAction({
    adminId,
    action: `native_wallet_${resolution}`,
    paymentRequestId,
    detail: detail ?? resolution,
  });
  res.status(200).json({ status: true, msg: 'Native wallet attempt reconciled', data: result });
}

export async function listPaymentReliabilityAudit(req: Request, res: Response): Promise<void> {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      admin_id: string;
      action: string;
      order_id: string | null;
      payment_request_id: string | null;
      alert_id: string | null;
      detail: string | null;
      created_at: Date;
    }>
  >`
    SELECT id::text, admin_id, action, order_id, payment_request_id,
           alert_id::text, detail, created_at
    FROM payment_reliability_admin_audit
    ORDER BY created_at DESC
    LIMIT ${limit}
  `;
  res.status(200).json({ status: true, data: rows });
}