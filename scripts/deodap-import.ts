// Run with tsx outside the request path. Input is a normalized authorized CSV.
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { quote, type Policy } from './deodap-pricing';
import { createHash } from 'node:crypto';
import { parse, CsvError } from 'csv-parse';
import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

const required = ['product_id','sku','title','category','cost_paise','mrp_paise','stock'];
const optional = ['variant','description','images','specifications','gst','hsn','weight','dimensions','origin','manufacturer'];
type Row = Record<string,string>;
function total(s: string) {
  if (!/^\d+$/.test(s) || Number(s) > 2147483647) throw Error('Invalid supplier manifest count');
  return Number(s);
}
function reason(row: Row) {
  for (const key of required) if (!row[key]?.trim()) return 'Missing '+key;
  for (const key of ['cost_paise','mrp_paise','stock']) {
    if (!/^\d+$/.test(row[key]) || !Number.isSafeInteger(Number(row[key]))) return 'Invalid '+key;
  }
  if (!Number(row.cost_paise) || !Number(row.mrp_paise)) return 'Nonpositive price';
  return null;
}
async function main() {
  const [mode,file,products,skus] = process.argv.slice(2);
  const sellerId = process.env.DEODAP_SELLER_ID;
  const authorizationRef = process.env.DEODAP_AUTHORIZATION_REF;
  if (!sellerId || !authorizationRef || !file || !['prepare','work'].includes(mode)) throw Error('Missing import configuration');
  const seller = await prisma.seller.findUnique({where:{id:sellerId}, select:{storeName:true,status:true}});
  if (seller?.storeName !== 'SHOPTANTRA ENTERPRISE' || seller.status !== 'ACTIVE') throw Error('Central seller unavailable');
  const policyText = process.env.DEODAP_PRICING_FILE ? await readFile(process.env.DEODAP_PRICING_FILE,'utf8') : '';
  const policy:Policy|null = policyText ? JSON.parse(policyText) : null;
  const snapshotHash = () => createHash('sha256').update(createHash('sha256').update(policyText).digest());
  const hash = snapshotHash();
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  const identity = {digest:hash.digest('hex'), sellerId, authorizationRef, expectedProducts:total(products), expectedSkus:total(skus)};
  const job = await prisma.deoDapImport.upsert({where:{sellerId_digest_expectedProducts_expectedSkus_authorizationRef:identity},create:identity, update:{}});
  console.log('Import',job.id,job.status);
  if (mode === 'prepare' || job.status !== 'QUEUED') return;
  let cursor = job.processed, number = 0;
  let batch: Row[] = [];
  async function flush() {
    if (!batch.length) return true;
    const done = await prisma.$transaction(async tx => {
      const lock = await tx.deoDapImport.updateMany({where:{id:job.id,status:'QUEUED',processed:cursor},data:{processed:{increment:batch.length}}});
      if (!lock.count) return false;
      const seen = new Set((await tx.deoDapRow.findMany({where:{importId:job.id,sku:{in:batch.map(r=>r.sku.trim())}},select:{sku:true}})).map(r=>r.sku));
      const rows = batch.map((row,i)=>{
        const sku = row.sku.trim();
        const error = reason(row) || (seen.has(sku)?'Duplicate SKU':null);
        if (!error) seen.add(sku);
        const pricing = !error && policy ? quote(policy,sku,row.category,Number(row.cost_paise),Number(row.mrp_paise)) : null;
        return {importId:job.id,number:cursor+i+1,sku:error?null:sku,productKey:error?null:row.product_id.trim(),...(error?{error}:{data:{...row,pricing}})};
      });
      await tx.deoDapRow.createMany({data:rows});
      await tx.deoDapImport.update({where:{id:job.id},data:{failed:{increment:rows.filter(r=>'error' in r).length}}});
      return true;
    });
    cursor+=batch.length; batch=[]; return done;
  }
  const bytes = createReadStream(file);
  const check = snapshotHash();
  const parser = parse({bom:true,skip_empty_lines:true,max_record_size:1024*1024,columns:(headers:string[])=>{
    if (required.some(k=>!headers.includes(k)) || new Set(headers).size!==headers.length || headers.some(k=>![...required,...optional].includes(k))) throw Error('Invalid normalized CSV headers');
    return headers;
  }});
  bytes.on('error',e=>parser.destroy(e)).on('data',b=>check.update(b)).pipe(parser);
  try {
    for await (const row of parser) {
      if (++number<=job.processed) continue;
      batch.push(row);
      if (batch.length===200 && !await flush()) return;
    }
    if (!await flush()) return;
    const [counts] = await prisma.$queryRaw<{products:number;skus:number}[]>`SELECT COUNT(DISTINCT "productKey")::int AS products, COUNT("sku")::int AS skus FROM "DeoDapRow" WHERE "importId"=${job.id}`;
    const problem = check.digest('hex')!==identity.digest?'File changed during import':
      counts.skus!==number?'See rejected CSV records':
      counts.products!==identity.expectedProducts || counts.skus!==identity.expectedSkus?'Manifest totals differ from distinct products or SKUs':null;
    await prisma.deoDapImport.updateMany({where:{id:job.id,status:'QUEUED',processed:cursor},data:{status:problem?'INCOMPLETE':'STAGED',reason:problem}});
  } catch(e) {
    if (!(e instanceof CsvError) && !(e instanceof Error && e.message==='Invalid normalized CSV headers')) throw e;
    await prisma.deoDapImport.updateMany({where:{id:job.id,status:'QUEUED',processed:cursor},data:{status:'INCOMPLETE',reason:e instanceof CsvError?`CSV error ${e.code} after record ${number}`:e.message}});
  } finally { bytes.destroy(); parser.destroy(); }
}
main().catch(()=>{console.error('Import worker failed. Verify manifest, central seller, file access and database; rerun to resume.');process.exitCode=1;}).finally(()=>prisma.$disconnect());
