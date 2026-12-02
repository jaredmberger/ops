const KEY='research-agent:latest';
const ROOT='https://api.github.com/repos/jaredmberger/Ocean-Liner-Curator';
const ACTIONS='https://github.com/jaredmberger/Ocean-Liner-Curator/actions/workflows/historical-research-agent.yml';
const DAY=86400000;
const iso=n=>new Date(n).toISOString();
const date=n=>iso(n).slice(0,10);
export function summarize(runs,ledger,now=Date.now()){
  const today=Date.parse(date(now)+'T12:17:00Z');
  const history=Array.from({length:7},(_,i)=>{
    const due=today-(6-i)*DAY, day=date(due);
    const candidates=runs.filter(r=>r.event==='schedule'&&date(Date.parse(r.created_at))===day);
    const run=candidates[0];
    const entries=ledger.filter(e=>e.investigated_at===day);
    const recorded=entries.filter(e=>run&&typeof e.dossier==='string'&&e.dossier.includes('/actions/runs/'+run.id+'/')).length;
    const job=run?.jobs?.find(j=>j.name==='research');
    const guard=run?.jobs?.find(j=>j.name==='guard');
    let status;
    if(job?.conclusion==='success'&&recorded>=5&&run.conclusion==='success')status='operational';
    else if(run?.status==='completed'&&job?.conclusion==='skipped'&&guard?.conclusion==='success')status='blocked';
    else if(run?.status==='completed'&&run.conclusion!=='success')status='failed';
    else if(run?.status==='completed'&&job?.conclusion==='success')status='incomplete';
    else if(run&&run.status!=='completed')status=now>=due+2*3600000?'delayed':'running';
    else if(run)status='unknown';
    else if(now<due)status='scheduled';
    else if(now<due+3600000)status='awaiting';
    else if(now<due+2*3600000)status='delayed';
    else status='missed';
    return {date:day,dueAt:iso(due),status,recorded,runId:run?.id??null};
  });
  const last=ledger.map(e=>e.investigated_at).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1)||null;
  return {schemaVersion:1,service:'historical-research-agent',checkedAt:iso(now),status:history.at(-1).status,lastRecordedResearchDate:last,nextScheduledAt:iso(now<today?today:today+DAY),history,actionsUrl:ACTIONS};
}
async function get(path,env){
  const headers={'Accept':'application/vnd.github+json','User-Agent':'Curator-Ops','X-GitHub-Api-Version':'2022-11-28'};
  if(env.GITHUB_TOKEN)headers.Authorization='Bearer '+env.GITHUB_TOKEN;
  const res=await fetch(ROOT+path,{headers,signal:AbortSignal.timeout(10000)});
  if(!res.ok)throw new Error('GitHub returned HTTP '+res.status);
  return res.json();
}
async function refresh(env){
  const kv=env.CURATOR_OPS_RECORDS;
  const old=await kv.get(KEY,'json');
  if(old&&Date.now()-Date.parse(old.checkedAt)<14*60000)return;
  try{
    const since=date(Date.now()-7*DAY);
    const [data,file]=await Promise.all([get('/actions/workflows/historical-research-agent.yml/runs?event=schedule&created=%3E%3D'+since+'&per_page=100',env),get('/contents/research/agent-ledger.json',env)]);
    if(!Array.isArray(data.workflow_runs)||data.total_count>100||file.encoding!=='base64')throw new Error('Incomplete GitHub evidence');
    const parsed=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\s/g,'')),c=>c.charCodeAt(0))));
    const entries=Object.values(parsed["entries"]??{});
    if(!entries.length||!entries.every(e=>typeof e.investigated_at==='string'))throw new Error('Unrecognized ledger schema');
    const runs=await Promise.all(data.workflow_runs.map(async r=>({...r,jobs:r.status==='completed'?(await get('/actions/runs/'+r.id+'/jobs?per_page=100',env)).jobs:[]})));
    await kv.put(KEY,JSON.stringify(summarize(runs,entries)));
  }catch(e){await kv.put(KEY,JSON.stringify({schemaVersion:1,service:'historical-research-agent',checkedAt:iso(Date.now()),status:'unknown',error:String(e.message),lastRecordedResearchDate:old?.lastRecordedResearchDate??null,history:old?.history??[],actionsUrl:ACTIONS}));}
}
async function read(env){
  const s=await env.CURATOR_OPS_RECORDS.get(KEY,'json');
  if(!s)return {status:'unknown',error:'Awaiting first monitor check',history:[],actionsUrl:ACTIONS};
  return Date.now()-Date.parse(s.checkedAt)>30*60000?{...s,status:'unknown',error:'Monitor snapshot is stale'}:s;
}
const esc=v=>String(v??'—').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function card(s){
  const local=v=>v?new Date(v).toLocaleString('en-US',{timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'}):'—';
  return '<section style="border:1px solid var(--line,#555);border-radius:12px;padding:16px;margin:16px 0"><h2>Historical Research Agent</h2><p><strong>'+esc(s.status.toUpperCase())+'</strong> · Last recorded research: '+esc(s.lastRecordedResearchDate)+'</p><p>Next scheduled: '+esc(local(s.nextScheduledAt))+' · Checked: '+esc(local(s.checkedAt))+'</p><div style="display:flex;flex-wrap:wrap;gap:12px">'+(s.history||[]).map(d=>'<div><strong>'+esc(d.date.slice(5))+'</strong><br>'+esc(d.status)+' · '+esc(d.recorded)+'/5</div>').join('')+'</div><p>'+esc(s.error||'Scheduled runs only; ledger records are not editorial approvals.')+'</p><a href="'+ACTIONS+'">GitHub Actions →</a> · <a href="/api/research-agent">Status JSON →</a></section>';
}
export function withResearchMonitor(base){return {
 async scheduled(controller,env,ctx){ctx.waitUntil(refresh(env));return base.scheduled(controller,env,ctx);},
 async fetch(request,env,ctx){
  const path=new URL(request.url).pathname;
  if(request.method==='GET'&&path==='/api/research-agent')return Response.json(await read(env),{headers:{'cache-control':'no-store'}});
  const response=await base.fetch(request,env,ctx);
  if(request.method!=='GET'||!['/','/api/status'].includes(path))return response;
  const s=await read(env),headers=new Headers(response.headers);headers.delete('content-length');headers.delete('etag');
  if(path==='/api/status'&&response.ok){const data=await response.json();return new Response(JSON.stringify({...data,researchAgent:s}),{status:response.status,headers});}
  if(path==='/'&&headers.get('content-type')?.includes('text/html')){const body=await response.text();return new Response(body.replace('</main>',card(s)+'</main>').replace(/(<\/body>)(?![\s\S]*<\/body>)/, (m)=>body.includes('</main>')?m:card(s)+m),{status:response.status,headers});}
  return response;
 }
};}
