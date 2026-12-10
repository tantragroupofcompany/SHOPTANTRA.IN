import { prisma } from './prisma';
import { getRazorpayConfig, round2 } from './razorpay';

export interface InitiateRefundParams {
  orderId: string;
  amount?: number; // omit for full remaining refund
  reason?: string;
  speed?: 'normal' | 'optimum';
  initiatedBy: string;
}

export interface SyncRefundEntityParams {
  razorpayRefundId: string;
  razorpayPaymentId?: string | null;
  amountPaise: number;
  currency?: string;
  status: string; // 'pending' | 'processed' | 'failed'
  speed?: string | null;
  reason?: string | null;
  failureReason?: string | null;
  notes?: Record<string, unknown> | null;
  initiatedBy?: string;
}

function mapRazorpayRefundStatus(rawStatus: string): 'PENDING' | 'PROCESSED' | 'FAILED' {
  const s = String(rawStatus || '').toLowerCase();
  if (s === 'processed') return 'PROCESSED';
  if (s === 'failed') return 'FAILED';
  return 'PENDING';
}

/**
 * Recompute order/payment refund totals from the authoritative Refund ledger and
 * apply any incremental seller settlement/wallet adjustment idempotently.
 */
export async function syncOrderRefundTotalsAndSellerLedger(orderId: string, paymentId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const payment = await tx.payment.findUnique({
      where: { id: paymentId },
      select: { id: true, orderId: true, amount: true, status: true },
    });
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { id: true, orderNumber: true, totalAmount: true, sellerId: true, status: true, paymentStatus: true },
    });
    if (!payment || !order) return;

    const processedAgg = await tx.refund.aggregate({
      where: { paymentId: payment.id, status: 'PROCESSED' },
      _sum: { amount: true },
    });
    const pendingCount = await tx.refund.count({
      where: { paymentId: payment.id, status: 'PENDING' },
    });

    const totalRefundedOnPayment = round2(Number(processedAgg._sum.amount || 0));
    const isFullPaymentRefund = totalRefundedOnPayment >= round2(payment.amount) - 0.01 && totalRefundedOnPayment > 0;
    const paymentRefundStatus =
      totalRefundedOnPayment <= 0
        ? pendingCount > 0
          ? 'PENDING'
          : 'NONE'
        : isFullPaymentRefund
          ? 'FULL'
          : 'PARTIAL';

    await tx.payment.update({
      where: { id: payment.id },
      data: {
        refundedAmount: totalRefundedOnPayment,
        refundStatus: paymentRefundStatus,
        status: isFullPaymentRefund
          ? 'REFUNDED'
          : totalRefundedOnPayment > 0
            ? 'PARTIALLY_REFUNDED'
            : payment.status,
      },
    });

    const orderRefundAgg = await tx.refund.aggregate({
      where: { orderId: order.id, status: 'PROCESSED' },
      _sum: { amount: true },
    });
    const orderPendingCount = await tx.refund.count({
      where: { orderId: order.id, status: 'PENDING' },
    });

    const totalRefundedOnOrder = round2(Number(orderRefundAgg._sum.amount || 0));
    const isFullOrderRefund = totalRefundedOnOrder >= round2(order.totalAmount) - 0.01 && totalRefundedOnOrder > 0;
    const orderRefundStatus =
      totalRefundedOnOrder <= 0
        ? orderPendingCount > 0
          ? 'REFUND_PENDING'
          : null
        : isFullOrderRefund
          ? 'REFUNDED'
          : 'PARTIALLY_REFUNDED';

    await tx.order.update({
      where: { id: order.id },
      data: {
        refundAmount: totalRefundedOnOrder,
        refundStatus: orderRefundStatus,
        paymentStatus: isFullOrderRefund
          ? 'REFUNDED'
          : totalRefundedOnOrder > 0
            ? 'PARTIALLY_REFUNDED'
            : order.paymentStatus,
        status: isFullOrderRefund ? 'REFUNDED' : order.status,
      },
    });

    if (totalRefundedOnOrder > 0 && order.sellerId) {
      const ratio = order.totalAmount > 0 ? Math.min(1, totalRefundedOnOrder / order.totalAmount) : 1;
      const settlement = await tx.sellerSettlement.findUnique({
        where: { orderId: order.id },
      });
      const commission = await tx.commission.findUnique({
        where: { orderId: order.id },
      });

      const baseSellerPayout = settlement?.sellerAmount ?? commission?.sellerPayout ?? 0;
      const targetSellerAdjustment = round2(baseSellerPayout * ratio);

      if (settlement) {
        const previousAdjustment = round2(Number(settlement.refundAdjustment || 0));
        const delta = round2(targetSellerAdjustment - previousAdjustment);

        if (delta > 0.009) {
          const nextNet = round2(Math.max(0, settlement.sellerAmount - targetSellerAdjustment));
          const nextSettlementStatus =
            isFullOrderRefund && settlement.status !== 'TRANSFERRED'
              ? 'CANCELLED'
              : settlement.status;

          await tx.sellerSettlement.update({
            where: { id: settlement.id },
            data: {
              refundAdjustment: targetSellerAdjustment,
              netSellerAmount: nextNet,
              status: nextSettlementStatus,
              failureReason: isFullOrderRefund
                ? 'Order fully refunded to buyer'
                : settlement.failureReason,
            },
          });

          const wallet = await tx.vendorWallet.findUnique({
            where: { sellerId: order.sellerId },
          });
          if (wallet) {
            // Deduct from pendingEarnings first if uncaptured/pending, otherwise from withdrawable balance
            const fromPending = Math.min(Math.max(0, wallet.pendingEarnings), delta);
            const fromBalance = round2(delta - fromPending);

            await tx.vendorWallet.update({
              where: { id: wallet.id },
              data: {
                pendingEarnings: { decrement: fromPending },
                balance: { decrement: fromBalance },
              },
            });

            await tx.walletTransaction.create({
              data: {
                walletId: wallet.id,
                amount: delta,
                type: 'DEBIT',
                description: `Refund adjustment for Order ${order.orderNumber} (₹${totalRefundedOnOrder} refunded)`,
              },
            });
          }
        }
      }

      if (commission && isFullOrderRefund && commission.status !== 'CANCELLED') {
        await tx.commission.update({
          where: { id: commission.id },
          data: { status: 'CANCELLED', failureReason: 'Full refund processed' },
        });
      }
    }
  });
}

/**
 * Sync a Razorpay refund entity (from refund API response or webhook event) into DB.
 */
export async function syncRazorpayRefundEntity(params: SyncRefundEntityParams) {
  const { ensureSchema } = await import('./dbBootstrap');
  await ensureSchema();

  const amountInr = round2(params.amountPaise / 100);
  const mappedStatus = mapRazorpayRefundStatus(params.status);

  // Locate existing refund by razorpayRefundId first
  const existingRefund = await prisma.refund.findUnique({
    where: { razorpayRefundId: params.razorpayRefundId },
  });

  if (existingRefund) {
    const updated = await prisma.refund.update({
      where: { id: existingRefund.id },
      data: {
        status: mappedStatus,
        failureReason: params.failureReason ?? existingRefund.failureReason,
        processedAt: mappedStatus === 'PROCESSED' ? (existingRefund.processedAt ?? new Date()) : existingRefund.processedAt,
      },
    });
    await syncOrderRefundTotalsAndSellerLedger(updated.orderId, updated.paymentId);
    return updated;
  }

  // Otherwise resolve payment(s) by razorpayPaymentId
  if (!params.razorpayPaymentId) {
    return null;
  }

  const payments = await prisma.payment.findMany({
    where: { razorpayPaymentId: params.razorpayPaymentId },
    orderBy: { createdAt: 'asc' },
  });

  if (payments.length === 0) {
    return null;
  }

  // Check if notes specify a target orderId (useful for multi-seller orders)
  const noteOrderId = params.notes?.orderId ? String(params.notes.orderId) : null;
  const targetPayment =
    (noteOrderId && payments.find((p) => p.orderId === noteOrderId)) || payments[0];

  const created = await prisma.refund.create({
    data: {
      orderId: targetPayment.orderId,
      paymentId: targetPayment.id,
      razorpayRefundId: params.razorpayRefundId,
      amount: amountInr,
      currency: String(params.currency || 'INR').toUpperCase(),
      status: mappedStatus,
      speed: params.speed || 'normal',
      reason: params.reason || (params.notes?.reason ? String(params.notes.reason) : 'Customer/Admin Refund'),
      notes: params.notes ? JSON.stringify(params.notes) : null,
      initiatedBy: params.initiatedBy || 'WEBHOOK',
      failureReason: params.failureReason || null,
      processedAt: mappedStatus === 'PROCESSED' ? new Date() : null,
    },
  });

  await syncOrderRefundTotalsAndSellerLedger(created.orderId, created.paymentId);
  return created;
}

/**
 * Admin-initiated Razorpay full or partial refund for an Order.
 */
export async function initiateOrderRefund(params: InitiateRefundParams) {
  const { ensureSchema } = await import('./dbBootstrap');
  await ensureSchema();

  const rzpConfig = getRazorpayConfig();
  if (!rzpConfig) {
    throw Object.assign(new Error('Razorpay is not configured on this server.'), { status: 503 });
  }

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: {
      payments: {
        where: { gateway: 'RAZORPAY' },
        orderBy: { createdAt: 'desc' },
      },
      refunds: true,
    },
  });

  if (!order) {
    throw Object.assign(new Error('Order not found.'), { status: 404 });
  }

  const capturedPayment = order.payments.find(
    (p) =>
      ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].includes(String(p.status).toUpperCase()) &&
      Boolean(p.razorpayPaymentId)
  );

  if (!capturedPayment || !capturedPayment.razorpayPaymentId) {
    throw Object.assign(
      new Error('No captured Razorpay payment found for this order.'),
      { status: 400 }
    );
  }

  const committedRefundSum = round2(
    order.refunds
      .filter((r) => r.status === 'PROCESSED' || r.status === 'PENDING')
      .reduce((acc, r) => acc + Number(r.amount || 0), 0)
  );

  const maxRefundable = round2(capturedPayment.amount - committedRefundSum);
  if (maxRefundable <= 0) {
    throw Object.assign(new Error('This payment has already been fully refunded.'), { status: 400 });
  }

  const requestedAmount =
    params.amount !== undefined && params.amount !== null
      ? round2(Number(params.amount))
      : maxRefundable;

  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    throw Object.assign(new Error('Refund amount must be greater than zero.'), { status: 400 });
  }

  if (requestedAmount > maxRefundable + 0.01) {
    throw Object.assign(
      new Error(`Refund amount ₹${requestedAmount} exceeds remaining refundable amount ₹${maxRefundable}.`),
      { status: 400 }
    );
  }

  const speed = params.speed === 'optimum' ? 'optimum' : 'normal';
  const reason = (params.reason || 'Admin initiated refund').slice(0, 200);

  const rzpRefund: any = await rzpConfig.client.payments.refund(capturedPayment.razorpayPaymentId, {
    amount: Math.round(requestedAmount * 100),
    speed,
    notes: {
      orderId: order.id,
      orderNumber: order.orderNumber,
      reason,
      initiatedBy: params.initiatedBy.slice(0, 100),
    },
  });

  const savedRefund = await syncRazorpayRefundEntity({
    razorpayRefundId: rzpRefund.id,
    razorpayPaymentId: capturedPayment.razorpayPaymentId,
    amountPaise: Number(rzpRefund.amount || Math.round(requestedAmount * 100)),
    currency: rzpRefund.currency || 'INR',
    status: rzpRefund.status || 'pending',
    speed: rzpRefund.speed_processed || rzpRefund.speed_requested || speed,
    reason,
    notes: {
      orderId: order.id,
      orderNumber: order.orderNumber,
      reason,
      initiatedBy: params.initiatedBy,
    },
    initiatedBy: params.initiatedBy,
  });

  return {
    success: true,
    refund: savedRefund,
    razorpayRefund: {
      id: rzpRefund.id,
      status: rzpRefund.status,
      amount: round2(Number(rzpRefund.amount || 0) / 100),
      currency: rzpRefund.currency || 'INR',
    },
  };
}
