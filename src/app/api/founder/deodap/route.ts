import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '../../../../middleware/index';
import { prisma } from '../../../../lib/prisma';

async function founder(req: NextRequest) {
  const guard = await requireRole(req,['FOUNDER']);
  if (guard instanceof NextResponse) return guard;
  if (!guard.userId) return NextResponse.json({error:'Founder account required'},{status:403});
  try {
    const active = await prisma.user.findFirst({where:{id:String(guard.userId),role:'FOUNDER',isActive:true},select:{id:true}});
    return active ? null : NextResponse.json({error:'Founder account required'},{status:403});
  } catch { return NextResponse.json({error:'Account verification unavailable'},{status:503}); }
}

export async function GET(req: NextRequest) {
  const denied = await founder(req);
  if (denied) return denied;
  try {
    const job = await prisma.deoDapImport.findFirst({orderBy:{createdAt:'desc'},select:{
      id:true,status:true,expectedProducts:true,expectedSkus:true,processed:true,failed:true,reason:true,
    }});
    const last = Number(req.nextUrl.searchParams.get('after') || 0);
    if (!Number.isSafeInteger(last) || last<0 || last>2147483647) return NextResponse.json({error:'Invalid record number'},{status:400});
    const errors = job ? await prisma.deoDapRow.findMany({where:{importId:job.id,error:{not:null},number:{gt:last}},select:{number:true,error:true},orderBy:{number:'asc'},take:50}) : [];
    return NextResponse.json({job,errors},{headers:{'Cache-Control':'private, no-store'}});
  } catch { return NextResponse.json({error:'Catalogue status unavailable'},{status:503}); }
}

export async function POST(req: NextRequest) {
  const denied = await founder(req);
  if (denied) return denied;
  if (req.headers.get('origin')!==req.nextUrl.origin || !req.headers.get('content-type')?.startsWith('application/json')) return NextResponse.json({error:'Invalid request origin'},{status:403});
  const body = await req.json().catch(()=>null);
  if (typeof body?.id!=='string' || !['queue','pause'].includes(body.action)) return NextResponse.json({error:'Invalid import action'},{status:400});
  try {
    const pause = body.action==='pause';
    const result = await prisma.deoDapImport.updateMany({where:{id:body.id,status:{in:pause?['QUEUED']:['READY','PAUSED']}},data:{status:pause?'PAUSED':'QUEUED'}});
    return NextResponse.json({changed:!!result.count},{status:result.count?200:409});
  } catch { return NextResponse.json({error:'Catalogue update unavailable'},{status:503}); }
}
