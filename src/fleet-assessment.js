// Shared fleet assessment: verification uncertainty is not a confirmed outage.
export function assessFleet({reachability,drift,scheduled}={}){
  const rs=reachability?.summary||{}, ds=drift?.summary||{}, ss=scheduled?.summary||{};
  const reasons=[];
  const add=(state,category,count,items,label)=>{if(count>0)reasons.push({state,category,count,detail:label+(items.length?': '+items.join(', '):'')});};
  const names=(snapshot,predicate)=>(snapshot?.services||[]).filter(predicate).map(s=>s.name||s.id||'Unnamed service');
  add('attention','reachability',rs.persistent,names(reachability,s=>s.effectiveState==='persistent'),'Persistent reachability failures');
  add('attention','deployment',ds.drift,names(drift,s=>s.state==='drift'),'Confirmed deployment drift');
  add('attention','scheduled',ss.stale,names(scheduled,s=>s.status==='stale'),'Stale scheduled work');
  add('attention','scheduled',ss.unreachable,names(scheduled,s=>s.status==='unreachable'),'Unreachable scheduled work');
  add('degraded','reachability',rs.degraded,names(reachability,s=>s.effectiveState==='degraded'),'Degraded reachability');
  add('advisory','deployment',ds.unknown,names(drift,s=>s.state==='unknown'),'Unverified deployment');
  add('advisory','scheduled',ss.unknown,names(scheduled,s=>s.status==='unknown'),'Unverified scheduled work');
  for(const [category,snapshot] of Object.entries({reachability,deployment:drift,scheduled})){
    if(!snapshot?.generatedAt||!snapshot?.summary) add('advisory',category,1,[],category+' snapshot unavailable');
  }
  add('observing','reachability',rs.observing,names(reachability,s=>s.effectiveState==='observing'),'First reachability failure');
  add('observing','deployment',ds.pending,names(drift,s=>s.state==='pending'),'Deployment in progress');
  const state=['attention','degraded','advisory','observing'].find(state=>reasons.some(r=>r.state===state))||'healthy';
  return {state,reasons,detail:reasons.length?reasons.map(r=>r.detail+' ('+r.count+')').join(' · '):'All fleet checks verified and healthy.'};
}
