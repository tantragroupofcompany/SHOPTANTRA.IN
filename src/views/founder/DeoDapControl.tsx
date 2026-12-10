import { useEffect, useState } from 'react';
type Job = { id:string; status:string; expectedProducts:number; expectedSkus:number; processed:number; failed:number; reason:string|null };
type Report = { job:Job|null; errors:{number:number;error:string}[] };
const api='/api/founder/deodap';
export default function DeoDapControl() {
  const [report,setReport]=useState<Report|null>(null);
  const [problem,setProblem]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [after,setAfter]=useState(0);
  useEffect(()=>{
    let active=true;
    let timer:ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const res=await fetch(api+'?after='+after,{cache:'no-store'});
        if(!res.ok) throw Error();
        const data:Report=await res.json();
        if(active){setReport(data);setProblem('');}
      } catch {if(active){setProblem('Catalogue status unavailable.');setReport(null);}}
      finally {if(active) timer=setTimeout(load,5000);}
    }
    void load();
    return ()=>{active=false;clearTimeout(timer);};
  },[refresh,after]);
  const job=report?.job;
  async function act(action:string) {
    try {
      const res=await fetch(api,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:job?.id,action})});
      if(!res.ok) throw Error();
      setRefresh(i=>i+1);
    } catch {setProblem('Import action failed. Check current status before retrying.');}
  }
  return <section className="rounded-xl border p-4 space-y-2">
    <h2 className="font-semibold">Shop Tantra × DeoDap Control Center</h2>
    <p>Private catalogue staging · SHOPTANTRA ENTERPRISE</p>
    {problem && <p role="alert">{problem}</p>}
    {!report && !problem && <p>Loading import status…</p>}
    {report && !job && <p>Awaiting an authorized supplier export and manifest. Catalogue size unknown.</p>}
    {job && <><p>{job.status} · Manifest: {job.expectedProducts} products / {job.expectedSkus} SKUs</p>
      <p>{job.processed-job.failed} SKU records staged · {job.failed} rejected · {Math.max(0,job.expectedSkus-job.processed)} pending · 0 published by this importer</p>
      {job.reason && <p>{job.reason}</p>}
      {report?.errors.map(r=><p key={r.number}>Record {r.number}: {r.error}</p>)}
      {report?.errors.length===50 && <button onClick={()=>setAfter(report.errors[49].number)}>Next errors</button>}
      {after>0 && <button onClick={()=>setAfter(0)}>First errors</button>}
      {['READY','PAUSED','QUEUED'].includes(job.status) && <button className="underline" onClick={()=>void act(job.status==='QUEUED'?'pause':'queue')}>{job.status==='QUEUED'?'Pause import':'Queue import'}</button>}
    </>}
    <p>Supplier payments, fulfillment and branded packaging are not enabled.</p>
  </section>;
}
