import { prisma } from '../../../../lib/prisma';
import { productImages } from '../../../../lib/productImages';

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get('q')?.trim();
  if (!q || q.length < 2 || q.length > 80) return Response.json([]);
  try {
    const rows = await prisma.product.findMany({
      where: { status: { equals: 'ACTIVE', mode: 'insensitive' },
        title: { contains: q, mode: 'insensitive' } },
      select: { id: true, title: true, category: true, price: true, images: true, seller: { select: {storeName: true} } },
      orderBy: { createdAt: 'desc' }, take: 5,
    });
    return Response.json(rows.map(p => ({...p, images: productImages(p.images).slice(0,1), seller: p.seller.storeName})));
  } catch {
    return Response.json([], {status: 503});
  }
}
