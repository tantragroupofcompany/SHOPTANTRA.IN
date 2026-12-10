import { prisma } from '../../../../lib/prisma';

async function ranking(since?: Date) {
  const rows = await prisma.orderItem.groupBy({
    by: ['productId'],
    where: {
      productId: { not: null },
      product: { status: { equals: 'ACTIVE', mode: 'insensitive' } },
      order: { status: { equals: 'DELIVERED', mode: 'insensitive' }, refundAmount: 0,
        ...(since && { createdAt: { gte: since } }) },
    },
    _sum: { quantity: true },
    orderBy: { _sum: { quantity: 'desc' } },
    take: 8,
  });
  return rows.map(row => row.productId);
}

export async function GET() {
  try {
    const [trending, best] = await Promise.all([ranking(new Date(Date.now() - 30 * 86400000)), ranking()]);
    return Response.json({ trending, best }, { headers: { 'Cache-Control': 'public, s-maxage=300' } });
  } catch {
    return Response.json({ error: 'Rankings unavailable' }, { status: 503 });
  }
}
