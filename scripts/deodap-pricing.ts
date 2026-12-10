// All money inputs are in paise. Markup is on landed cost. Gateway fees are
// charged on the final selling price; round the required price upwards.
export interface Rule {
  shipping:number; packaging:number; tax:number; gatewayBps:number;
  fixedProfit:number; markupBps:number; minimumPrice:number; minimumProfit:number;
}
export interface Policy { global:Rule; categories?:Record<string,Partial<Rule>>; skus?:Record<string,Partial<Rule>> }
export function quote(policy:Policy, sku:string, category:string, cost:number, mrp:number) {
  const rule={...policy.global,...(Object.prototype.hasOwnProperty.call(policy.categories??{},category)?policy.categories?.[category]:{}),
    ...(Object.prototype.hasOwnProperty.call(policy.skus??{},sku)?policy.skus?.[sku]:{})};
  const int=(n:number)=>{
    if(!Number.isSafeInteger(n)||n<0) throw Error('Invalid pricing rule');
    return BigInt(n);
  };
  const landed=int(cost)+int(rule.shipping)+int(rule.packaging)+int(rule.tax);
  const fee=int(rule.gatewayBps);
  if(fee>=10000n) throw Error('Gateway fee must be below 100 percent');
  const ceil=(n:bigint,d:bigint)=>(n+d-1n)/d;
  const max=(a:bigint,b:bigint)=>a>b?a:b;
  const profit=max(int(rule.minimumProfit),int(rule.fixedProfit)+ceil(landed*int(rule.markupBps),10000n));
  const price=max(int(rule.minimumPrice),ceil((landed+profit)*10000n,10000n-fee));
  if(price>int(mrp)) return {status:'PAUSED',reason:'Required profitable price exceeds MRP'};
  return {status:'QUOTED',pricePaise:Number(price),profitPaise:Number(price-landed-ceil(price*fee,10000n))};
}
