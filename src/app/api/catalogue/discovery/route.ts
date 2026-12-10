import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';

export async function GET() {
  const visible = {status:{equals:'ACTIVE',mode:'insensitive' as const}, OR:[
    {approvalStatus:null},{approvalStatus:''},{approvalStatus:{equals:'APPROVED',mode:'insensitive' as const}}]};
  const rank = (since?: Date) => prisma.orderItem.groupBy({
    by:['productId'], where:{product:visible, order:{status:'DELIVERED', paymentStatus:'PAID',
      ...(since ? {createdAt:{gte:since}} : {})}}, _sum:{quantity:true},
    orderBy:[{_sum:{quantity:'desc'}},{productId:'asc'}],take:20});
  try {
    const [lifetime, recent, reviews] = await Promise.all([
      rank(),rank(new Date(Date.now()-30*86400000)),
      prisma.review.findMany({where:{status:{equals:'approved',mode:'insensitive'},product:visible},
        orderBy:{createdAt:'desc'},take:3,select:{id:true,rating:true,comment:true,product:{select:{id:true,title:true}}}})]);
    return NextResponse.json({best:lifetime.map(r=>r.productId), trending:recent.map(r=>r.productId), reviews},
      {headers:{'Cache-Control':'public, s-maxage=60, stale-while-revalidate=60'}});
  } catch {return NextResponse.json({error:'Product discovery is temporarily unavailable.'},{status:503});}
}
