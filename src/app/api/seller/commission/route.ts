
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
    const sellerId = searchParams.get('sellerId');

    if (!sellerId) {
      if (!sessionUserId) {
        return NextResponse.json({ status: 'PENDING' });
      }
      const own = await prisma.sellerCommissionAgreement.findFirst({
        where: { sellerId: sessionUserId },
        orderBy: { agreementDate: 'desc' }
      });
      return NextResponse.json({ status: own ? 'HA_AGREEMENT' : 'NO_AGREEMENT', agreement: own || null });
    }

    if (!ELEVATED.has(role) && sessionUserId !== sellerId) {
      return NextResponse.json({ error: 'Access Denied' }, { status: 403 });
    }

    const agreement = await prisma.sellerCommissionAgreement.findFirst({
      where: { sellerId },
      orderBy: { agreementDate: 'desc' }
    });

    return NextResponse.json({ status: agreement ? 'HAS_AGREEMENT' : 'NO_AGREEMENT', agreement });
  } catch (error: any) {
    return NextResponse.json({ status: 'ERROR', message: error.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const guard = await requireRole(request as any, ['ADMIN', 'FOUNDER', 'CEO_MD', 'CHAIRMAN']);
    if (guard instanceof NextResponse) return guard;
    const role = String((guard as any).role || '');
    const sessionUserId = (guard as any).userId as string | undefined;

    const body = await request.json();
    const { action, sellerId, sellerName, businessName, commissionRate, commissionBase, effectiveDate } = body || {};

    if (!action) return NextResponse.json({ error: 'Action required' }, { status: 400 });

    if (action === 'create') {
      if (!sellerId || !sellerName) return NextResponse.json({ error: 'sellerId and sellerName required' }, { status: 400 });

      const agreement = await prisma.sellerCommissionAgreement.create({
        data: {
          sellerId,
          sellerName,
          businessName: businessName || '',
          commissionRate: commissionRate || 15,
          commissionBase: commissionBase || 'eligible product invoice value of completed sales',
          agreementDate: effectiveDate ? new Date(effectiveDate) : new Date(),
          status: 'PENDING',
          version: 1
        }
      });

      return NextResponse.json({ status: 'CREATED', agreement });
    }

    if (action === 'accept') {
      if (!sellerId) return NextResponse.json({ error: 'sellerId required' }, { status: 400 });

      // Find existing pending agreement
      const agreement = await prisma.sellerCommissionAgreement.findFirst({
        where: { sellerId, status: 'PENDING' }
      });
      if (!agreement) return NextResponse.json({ error: 'No pending agreement' }, { status: 404 });

      // Create acceptance record
      await prisma.sellerAgreementAcceptance.create({
        data: {
          agreementId: agreement.id,
          sellerId: agreement.sellerId,
          accepted: true,
          ipAddress: body?.ipAddress,
          userAgent: body?.userAgent,
          version: agreement.version
        }
      });

      // Update agreement status
      await prisma.sellerCommissionAgreement.update({
        where: { id: agreement.id },
        data: { status: 'ACCEPTED' }
      });

      return NextResponse.json({ status: 'ACCEPTED', agreement });
    }

    return NextResponse.json({ error: 'Unknown action: ' + action }, { status: 400 });
  } catch (error: any) {
    return NextResponse.json({ status: 'ERROR', message: error.message }, { status: 500 });
  }
}

