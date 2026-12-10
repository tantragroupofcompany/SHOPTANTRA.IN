import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireRole } from '../../../../middleware/index';
import { initiateOrderRefund } from '../../../../lib/refundService';

/**
 * GET /api/admin/refunds
 * List refunds with optional filters (orderId, paymentId, status, date range).
 * Authorized roles: ADMIN, FOUNDER, CEO_MD, CHAIRMAN
 */
export async function GET(request: Request) {
  try {
    const guard = await requireRole(request, ['ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
    if (guard instanceof NextResponse) return guard;

    const { searchParams } = new URL(request.url);
    const orderId = searchParams.get('orderId') || undefined;
    const paymentId = searchParams.get('paymentId') || undefined;
    const status = searchParams.get('status') || undefined;
    const from = searchParams.get('from') || undefined;
    const to = searchParams.get('to') || undefined;
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50', 10)));

    const where: any = {};
    if (orderId) where.orderId = orderId;
    if (paymentId) where.paymentId = paymentId;
    if (status) where.status = status;
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to) { const d = new Date(to); d.setHours(23, 59, 59, 999); where.createdAt.lte = d; }
    }

    const [refunds, total] = await Promise.all([
      prisma.refund.findMany({
        where,
        include: {
          order: { select: { orderNumber: true, buyerId: true, sellerId: true, totalAmount: true } },
          payment: { select: { razorpayPaymentId: true, amount: true, status: true, method: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.refund.count({ where }),
    ]);

    return NextResponse.json({
      success: true,
      data: refunds,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    console.error('Error fetching refunds:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to fetch refunds' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/refunds
 * Initiate a full or partial refund for an order via Razorpay.
 * Authorized roles: ADMIN, FOUNDER, CEO_MD, CHAIRMAN
 */
export async function POST(request: Request) {
  try {
    const guard = await requireRole(request, ['ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
    if (guard instanceof NextResponse) return guard;

    const body = await request.json();
    const { orderId, amount, reason, speed, initiatedBy } = body;

    if (!orderId) {
      return NextResponse.json({ error: 'orderId is required' }, { status: 400 });
    }

    const result = await initiateOrderRefund({
      orderId,
      amount: amount !== undefined ? Number(amount) : undefined,
      reason: reason || 'Admin initiated refund',
      speed: speed === 'optimum' ? 'optimum' : 'normal',
      initiatedBy: initiatedBy || 'ADMIN_API',
    });

    return NextResponse.json({ success: true, ...result });
  } catch (error: any) {
    console.error('Error initiating refund:', error);
    const status = error?.status || 500;
    return NextResponse.json(
      { error: error.message || 'Failed to initiate refund' },
      { status }
    );
  }
}