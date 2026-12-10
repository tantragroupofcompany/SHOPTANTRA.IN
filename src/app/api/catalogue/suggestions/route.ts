import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { productImages } from '../../../../lib/productImages';

export async function GET(request:Request) {
  const q = new URL(request.url).searchParams.get('q')?.trim();
  if (!q || q.length < 2 || q.length > 100) return NextResponse.json([]);
  const match = {contains:q,mode:'insensitive' as const};
  try {
    const rows = await prisma.product.findMany({take:5,orderBy:[{createdAt:'desc'},{id:'asc'}],
      where:{status:{equals:'ACTIVE',mode:'insensitive'}, AND:[
        {OR:[{approvalStatus:null},{approvalStatus:''},{approvalStatus:{equals:'APPROVED',mode:'insensitive'}}]},
        {OR:[{title:match},{sku:match},{category:match},{description:match},{seller:{storeName:match}}]}]},
      select:{id:true,title:true,price:true,category:true,images:true,seller:{select:{storeName:true}}}});
    return NextResponse.json(rows.map(p=>({...p,images:productImages(p.images).slice(0,1).map(i=>i.url),seller:p.seller.storeName})));
  } catch { return NextResponse.json({error:'Suggestions unavailable'},{status:503}); }
}
