
import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const action = searchParams.get('action');

    if (action === 'list-campaigns') {
      const sellerId = searchParams.get('sellerId');
      const status = searchParams.get('status');

      const where: any = {};
      if (sellerId) where.sellerId = sellerId;
      if (status) where.status = status;

      const campaigns = await prisma.sellerAdCampaign.findMany({
        where,
        include: { products: true },
        orderBy: { startDate: 'desc' }
      });

      return NextResponse.json({ campaigns });
    }

    if (action === 'list-by-seller') {
      const sellerId = searchParams.get('sellerId');
      if (!sellerId) return NextResponse.json({ error: 'sellerId required' }, { status: 400 });

      const campaigns = await prisma.sellerAdCampaign.findMany({
        where: { sellerId },
        include: { products: { select: { product: true, promotedAt: true } } },
        orderBy: { startDate: 'desc' }
      });

      return NextResponse.json({ campaigns });
    }

    return NextResponse.json({ status: 'ok', actions: ['list-campaigns', 'list-by-seller'] });
  } catch (error: any) {
    console.error('[admin/advertisements] Error:', error);
    return NextResponse.json({ error: 'Failed to fetch advertisements' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { action, sellerId, name, package: pkg, budget, startDate, endDate } = body || {};

    if (!action) return NextResponse.json({ error: 'Action required' }, { status: 400 });

    if (action === 'create-campaign') {
      if (!sellerId || !name) return NextResponse.json({ error: 'sellerId and name required' }, { status: 400 });

      const campaign = await prisma.sellerAdCampaign.create({
        data: {
          sellerId,
          name,
          package: pkg || 'BASIC',
          budget: budget || 0,
          spent: 0,
          startDate: startDate ? new Date(startDate) : new Date(),
          endDate: endDate ? new Date(endDate) : null,
          status: 'PENDING',
          impressions: 0,
          clicks: 0,
          conversions: 0
        }
      });

      return NextResponse.json({ status: 'CREATED', campaign });
    }

    if (action === 'update-status') {
      if (!sellerId || !body?.status) return NextResponse.json({ error: 'sellerId and status required' }, { status: 400 });

      const campaign = await prisma.sellerAdCampaign.update({
        where: { sellerId },
        data: { status: body.status }
      });

      return NextResponse.json({ status: 'UPDATED', campaign });
    }

    return NextResponse.json({ error: 'Unknown action: ' + action }, { status: 400 });
  } catch (error: any) {
    console.error('[admin/advertisements] Error:', error);
    return NextResponse.json({ error: 'Failed to process advertisement' }, { status: 500 });
  }
}

