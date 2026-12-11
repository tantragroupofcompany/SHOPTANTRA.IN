
import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireRole } from '../../../../middleware/index';

const ELEVATED = new Set(['ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);

export async function GET(request: Request) {
  try {
    const guard = await requireRole(request as any, ['SELLER', 'BUYER', 'ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
    if (guard instanceof NextResponse) return guard;
    const role = String((guard as any).role || '');
    const sessionUserId = (guard as any).userId as string | undefined;

    const { searchParams } = new URL(request.url);
    const userIdParam = searchParams.get('userId');

    // No explicit target: answer for the caller's own store (200 even when
    // the row does not exist yet — PENDING — so registration keeps polling).
    if (!userIdParam) {
      if (!sessionUserId) {
        return NextResponse.json({ status: 'PENDING' });
      }
      const own = await prisma.seller.findUnique({
        where: { userId: sessionUserId },
        select: { status: true, verificationStatus: true, rejectedAt: true, rejectionReason: true },
      });
      if (!own) {
        return NextResponse.json({ status: 'PENDING' });
      }
      return NextResponse.json({
        status: own.status,
        verificationStatus: own.verificationStatus,
        rejectedAt: own.rejectedAt,
        rejectionReason: own.rejectionReason,
        // Calculate eligibility
        eligibleAt: own.rejectedAt ? new Date(own.rejectedAt.getTime() + 24 * 60 * 60 * 1000) : null,
      });
    }

    // Explicit target: must be the caller's own account unless staff.
    if (!ELEVATED.has(role) && sessionUserId !== userIdParam) {
      return NextResponse.json(
        { error: 'Access Denied – you may only check your own store\'s approval.' },
        { status: 403 }
      );
    }

    const seller = await prisma.seller.findUnique({
      where: { userId: userIdParam },
      select: {
        status: true,
        verificationStatus: true,
        rejectedAt: true,
        rejectionReason: true,
      },
    });

    if (!seller) {
      return NextResponse.json({ status: 'PENDING' });
    }

    return NextResponse.json({
      status: seller.status,
      verificationStatus: seller.verificationStatus,
      rejectedAt: seller.rejectedAt,
      rejectionReason: seller.rejectionReason,
      eligibleAt: seller.rejectedAt ? new Date(seller.rejectedAt.getTime() + 24 * 60 * 60 * 1000) : null,
    });
  } catch (error: any) {
    console.error('Error fetching seller approval status:', error);
    return NextResponse.json({ status: 'PENDING' });
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requireRole(request as any, ['SELLER', 'ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
    if (guard instanceof NextResponse) return guard;
    const role = String((guard as any).role || '');
    const sessionUserId = (guard as any).userId as string | undefined;

    const body = await request.json();
    const { action, sellerId, rejectionReason } = body || {};

    if (!action) {
      return NextResponse.json({ error: 'Action is required.' }, { status: 400 });
    }

    if (action === 'reject') {
      if (!sellerId) {
        return NextResponse.json({ error: 'sellerId is required.' }, { status: 400 });
      }
      // Validate caller can reject this seller
      if (!ELEVATED.has(role) && sessionUserId !== sellerId) {
        return NextResponse.json({ error: 'Access Denied – you may only reject your own store.' }, { status: 403 });
      }

      const now = new Date();
      await prisma.seller.update({
        where: { id: sellerId },
        data: {
          status: 'REJECTED',
          verificationStatus: 'REJECTED',
          rejectedAt: now,
          rejectionReason,
        },
      });

      // Create reapplication record
      await prisma.sellerReapplication.create({
        data: {
          sellerId,
          rejectionReason,
          status: 'REJECTED',
          eligibleAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        },
      });

      return NextResponse.json({
        message: 'Seller application rejected. You can reapply after 24 hours.',
      });
    }

    if (action === 'reapply') {
      if (!sellerId) {
        return NextResponse.json({ error: 'sellerId is required.' }, { status: 400 });
      }

      const seller = await prisma.seller.findUnique({ where: { id: sellerId } });
      if (!seller) {
        return NextResponse.json({ error: 'Seller not found.' }, { status: 404 });
      }

      // Check 24-hour eligibility
      if (seller.rejectedAt) {
        const eligibleAt = new Date(seller.rejectedAt.getTime() + 24 * 60 * 60 * 1000);
        const now = new Date();
        if (now < eligibleAt) {
          const remainingMs = eligibleAt.getTime() - now.getTime();
          const remainingHours = Math.ceil(remainingMs / (60 * 60 * 1000));
          return NextResponse.json({
            message: Your reapplication is not yet available. Please wait approximately  more hour(s).,
            eligibleAt,
          });
        }
      }

      // Check existing reapplication
      const existingReapp = await prisma.sellerReapplication.findFirst({
        where: { sellerId, status: 'REAPPLIED' },
        orderBy: { createdAt: 'desc' },
      });

      if (existingReapp) {
        return NextResponse.json({
          message: 'A new application has already been submitted and is under review.',
        });
      }

      // Create new reapplication
      await prisma.sellerReapplication.create({
        data: {
          sellerId,
          status: 'REAPPLIED',
          eligibleAt: new Date(seller.rejectedAt?.getTime() ?? Date.now() + 24 * 60 * 60 * 1000),
        },
      });

      return NextResponse.json({
        message: 'Your reapplication is now available.',
      });
    }

    if (action === 'update') {
      if (!sellerId || !body.data) {
        return NextResponse.json({ error: 'sellerId and data are required.' }, { status: 400 });
      }

      const seller = await prisma.seller.findUnique({ where: { id: sellerId } });
      if (!seller) {
        return NextResponse.json({ error: 'Seller not found.' }, { status: 404 });
      }

      const { storeName, storeDescription, gstNumber, panNumber, businessType, city, state, pincode } = body.data;

      await prisma.seller.update({
        where: { id: sellerId },
        data: {
          storeName,
          storeDescription,
          gstNumber,
          panNumber,
          businessType,
          city,
          state,
          pincode,
        },
      });

      return NextResponse.json({ message: 'Seller information updated. Awaiting re-review.' });
    }

    return NextResponse.json({ error: 'Unknown action: ' + action }, { status: 400 });
  } catch (error: any) {
    console.error('Error in seller reapplication:', error);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 });
  }
}

