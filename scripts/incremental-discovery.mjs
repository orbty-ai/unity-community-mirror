import {names as naming} from './identity.mjs';
export const CALL_LIMIT=400;
export async function recent(api,control,now){
 const until=control.windowEnd||now,since=control.checkpoint||now-86400000;
 const q=encodeURIComponent('topic:'+naming.destination.internalName+'-plugin is:public fork:true pushed:'+new Date(since-3600000).toISOString()+'..'+new Date(until).toISOString());
 const found=[];let page=control.page||1,complete=false;
 for(let n=0;n<5;n++,page++){
  const data=await api('/search/repositories?q='+q+'&sort=updated&order=desc&per_page=100&page='+page);
  if(data.incomplete_results)throw Error('Incomplete recent search');
  found.push(...data.items);
  if(page*100>=Math.min(data.total_count,1000)){complete=data.total_count<=1000;break;}
 }
 // Search saturation is caught by the slower partitioned reconciliation, never hidden.
 if(complete){control.checkpoint=until;delete control.page;delete control.windowEnd;}
 else if(page>=10){control.saturated=true;control.checkpoint=until;delete control.page;delete control.windowEnd;}
 else{control.page=page;control.windowEnd=until;}
 return found;
}
export async function incrementalCandidates(api,state,control,discover,now=Date.now()){
 const day=new Date(now).toISOString().slice(0,10);
 if(control.day!==day){control.day=day;control.reconcile=Object.values(state.identities).map(x=>({id:x.repoId,full_name:x.repository,owner:{id:x.ownerId}}));if(!control.fullPending)control.fullRanges=[];control.fullPending=true;}
 const found=await recent(api,control,now);
 if(control.fullPending){const full=await discover(api,{pendingRanges:control.fullRanges||[],maxQueries:15});found.push(...full);control.fullRanges=full.pendingRanges||[];control.fullPending=control.fullRanges.length>0;if(full.heldRanges?.length)control.heldRanges=full.heldRanges;}
 const candidates=new Map((control.pending||[]).map(x=>[x.id,x]));
 for(const hit of found){const previous=control.seen?.[hit.id];const signature=JSON.stringify([hit.full_name,hit.owner?.id,hit.pushed_at,hit.updated_at]);if(previous!==signature)candidates.set(hit.id,{id:hit.id,full_name:hit.full_name,owner:{id:hit.owner?.id??hit.id},signature});}
 // Daily reconciliation is spread over bounded half-hourly runs, not a burst of 2N calls.
 for(const hit of (control.reconcile||[]).splice(0,25))candidates.set(hit.id,hit);
 return [...candidates.values()];
}
