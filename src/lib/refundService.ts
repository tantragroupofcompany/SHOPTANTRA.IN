import { prisma } from './prisma';
import { getRazorpayConfig, round2 } from './razorpay';

export interface InitiateRefundParams {
  orderId: string;
  retryRefundId?: string;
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
    const isFullPaymentRefund = totalRefundedOnPayment >= round2(payment.amount) && totalRefundedOnPayment > 0;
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
    const isFullOrderRefund = totalRefundedOnOrder >= round2(order.totalAmount) && totalRefundedOnOrder > 0;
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

        if (isFullOrderRefund && delta <= 0.009 && settlement.status !== 'TRANSFERRED') {
          await tx.sellerSettlement.update({where:{id:settlement.id},data:{status:'CANCELLED',failureReason:'Order fully refunded to buyer'}});
        }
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

  if (!params.razorpayRefundId || !Number.isSafeInteger(params.amountPaise) || params.amountPaise <= 0 ||
      String(params.currency || 'INR').toUpperCase() !== 'INR') throw new Error('Invalid refund details.');

  // Bind the provider response or first webhook to the already reserved amount.
  // Both paths can arrive at once. The reservation belongs to one order and payment.
  const reservationId = params.notes?.shopRefundId;
  if (typeof reservationId === 'string') {
    const result = await prisma.refund.updateMany({
      where:{id:reservationId, orderId:String(params.notes?.orderId || ''), amount:amountInr,
        OR:[{razorpayRefundId:null},{razorpayRefundId:params.razorpayRefundId}],
        payment:{razorpayPaymentId:params.razorpayPaymentId || ''}},
      data:{razorpayRefundId:params.razorpayRefundId},
    });
    if (result.count !== 1) throw new Error('Refund reservation does not match the payment.');
  }

  // Locate existing refund by razorpayRefundId first
  const existingRefund = await prisma.refund.findUnique({
    where: { razorpayRefundId: params.razorpayRefundId },
  });

  if (existingRefund) {
    // Razorpay can redeliver older pending events after a terminal update.
    if (mappedStatus !== 'PENDING') {
      await prisma.refund.updateMany({
        where: {id:existingRefund.id, status:{not:'PROCESSED'}},
        data: {status:mappedStatus, failureReason:params.failureReason ?? null,
          processedAt:mappedStatus === 'PROCESSED' ? new Date() : null},
      });
    }
    const updated = await prisma.refund.findUniqueOrThrow({where:{id:existingRefund.id}});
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
    noteOrderId ? payments.find(p => p.orderId === noteOrderId) : payments.length === 1 ? payments[0] : undefined;
  if (!targetPayment || amountInr > targetPayment.amount) {
    throw new Error('Refund requires reconciliation against the correct seller order.');
  }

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

  const speed = params.speed === 'optimum' ? 'optimum' : 'normal';
  const reason = (params.reason || 'Admin initiated refund').slice(0, 200);
  const reservation = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
    if (params.retryRefundId) {
      const previous = await tx.refund.findFirst({where:{id:params.retryRefundId,orderId:order.id,paymentId:capturedPayment.id,
        status:'PENDING',razorpayRefundId:null,notes:'idempotent-v1'}});
      if (!previous) throw Object.assign(new Error('This reservation is not eligible for replay. Reconcile it with the provider.'),{status:409});
      return previous;
    }
    const reserved = await tx.refund.aggregate({where:{orderId:order.id,status:{in:['PROCESSED','PENDING']}},_sum:{amount:true}});
    const remaining = round2(capturedPayment.amount - (reserved._sum.amount || 0));
    const amount = params.amount == null ? remaining : round2(params.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > remaining) {
      throw Object.assign(new Error('Amount exceeds the remaining refundable balance or is invalid.'), {status:400});
    }
    return tx.refund.create({data:{orderId:order.id,paymentId:capturedPayment.id,amount,status:'PENDING',speed,
      reason, notes:'idempotent-v1', initiatedBy:params.initiatedBy}});
  });
  const requestedAmount = reservation.amount;
  await syncOrderRefundTotalsAndSellerLedger(order.id,capturedPayment.id);
  const notes = {orderId:order.id, orderNumber:order.orderNumber, reason:reservation.reason || '',
    shopRefundId:reservation.id, initiatedBy:(reservation.initiatedBy || '').slice(0,100)};
  let rzpRefund;
  try {
    // SDK 2.9 drops X-Refund-Idempotency. Send this one documented API call
    // directly, with the same persisted request body and key on every replay.
    const response = await fetch('https://api.razorpay.com/v1/payments/'+encodeURIComponent(capturedPayment.razorpayPaymentId)+'/refund',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json','X-Refund-Idempotency':reservation.id,
        Authorization:'Basic '+Buffer.from(rzpConfig.keyId+':'+rzpConfig.keySecret).toString('base64')},
      body:JSON.stringify({amount:Math.round(requestedAmount*100),speed:reservation.speed,notes})});
    if (!response.ok) throw Object.assign(new Error('Provider rejected refund request'),{statusCode:response.status});
    rzpRefund = await response.json();
    if (rzpRefund.payment_id !== capturedPayment.razorpayPaymentId || Number(rzpRefund.amount) !== Math.round(requestedAmount*100) ||
        rzpRefund.currency !== 'INR' || !rzpRefund.id) throw new Error('Unexpected provider refund details');
  } catch (err: any) {
    // On an ambiguous network outcome, hold the amount until reconciliation.
    // Only a definitive rejection releases it for another request.
    const rejected = !params.retryRefundId && [400, 401, 403, 404, 422].includes(Number(err?.statusCode));
    await prisma.refund.updateMany({where:{id:reservation.id,status:'PENDING',razorpayRefundId:null},
      data:{status:rejected ? 'FAILED' : 'PENDING', failureReason:rejected ? 'Provider rejected refund' : 'Awaiting provider reconciliation'}});
    await syncOrderRefundTotalsAndSellerLedger(order.id,capturedPayment.id);
    throw Object.assign(new Error(rejected ? 'Refund was rejected by the provider.' : 'Refund outcome is pending reconciliation.'), {status:502});
  }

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
      shopRefundId: reservation.id,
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
