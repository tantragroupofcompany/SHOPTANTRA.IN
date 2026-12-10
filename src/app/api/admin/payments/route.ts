import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireRole } from '../../../../middleware/index';

/**
 * GET /api/admin/payments
 * Search and filter payment transactions with pagination.
 * Authorized roles: ADMIN, FOUNDER, CEO_MD, CHAIRMAN
 */
export async function GET(request: Request) {
  try {
    const guard = await requireRole(request, ['ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
    if (guard instanceof NextResponse) return guard;

    const { searchParams } = new URL(request.url);
    const query = searchParams.get('q') || undefined;
    const orderId = searchParams.get('orderId') || undefined;
    const razorpayPaymentId = searchParams.get('razorpayPaymentId') || undefined;
    const razorpayOrderId = searchParams.get('razorpayOrderId') || undefined;
    const status = searchParams.get('status') || undefined;
    const method = searchParams.get('method') || undefined;
    const gateway = searchParams.get('gateway') || undefined;
    const from = searchParams.get('from') || undefined;
    const to = searchParams.get('to') || undefined;
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50', 10)));

    const where: any = {};
    if (orderId) where.orderId = orderId;
    if (razorpayPaymentId) where.razorpayPaymentId = razorpayPaymentId;
    if (razorpayOrderId) where.razorpayOrderId = razorpayOrderId;
    if (status) where.status = status;
    if (method) where.method = method;
    if (gateway) where.gateway = gateway;
    if (from || to) {
      where.createdAt = {};
      if (from) where.createdAt.gte = new Date(from);
      if (to) { const d = new Date(to); d.setHours(23, 59, 59, 999); where.createdAt.lte = d; }
    }
    if (query) {
      where.OR = [
        { razorpayPaymentId: { contains: query, mode: 'insensitive' } },
        { razorpayOrderId: { contains: query, mode: 'insensitive' } },
        { transactionReference: { contains: query, mode: 'insensitive' } },
        { idempotencyKey: { contains: query, mode: 'insensitive' } },
      ];
    }

    const [payments, total] = await Promise.all([
      prisma.payment.findMany({
        where,
        include: {
          order: { select: { orderNumber: true, buyerId: true, sellerId: true, totalAmount: true, status: true, paymentStatus: true } },
          refunds: { select: { id: true, razorpayRefundId: true, amount: true, status: true, createdAt: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.payment.count({ where }),
    ]);

    return NextResponse.json({
      success: true,
      data: payments,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error: any) {
    console.error('Error fetching payments:', error);
    return NextResponse.json(
      { error: error.message || 'Failed to fetch payments' },
      { status: 500 }
    );
  }
}