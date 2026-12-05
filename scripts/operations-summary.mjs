import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
export function summary(snapshot,bytes,bundleBytes){
 const values=[['M_01','SNAPSHOT_BYTES',bytes],['M_02','BUNDLE_BYTES',bundleBytes??'NOT_AVAILABLE'],['M_03','ACTIVE_PLUGINS',snapshot.active?.length??0],['M_04','RELEASE_LOCKS',Object.keys(snapshot.locks??{}).length],['M_05','REJECTED_REPOS',Object.values(snapshot.status??{}).filter(s=>s.state==='rejected').length],['M_06','PENDING_REPOS',snapshot.discoveryPending?.length??0],['M_07','PENDING_RANGES',snapshot.discoveryRanges?.length??0],['M_08','API_CALLS','NOT_RECORDED'],['M_09','NETWORK_BYTES','NOT_RECORDED']];
 return '## Intake operations\n\n| ID | CATEGORY | VALUE |\n|---|---|---|\n'+values.map(v=>'| '+v.join(' | ')+' |').join('\n')+'\n\nSnapshot counts are cumulative/current state, not releases accepted in this run. Job durations: Actions job timestamps. API calls and network bytes are not instrumented; absence is not zero.\n';
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href&&process.env.GITHUB_STEP_SUMMARY){
 try{const bytes=await fs.readFile('snapshot.json');const bundle=await fs.stat('/tmp/intake.bundle').catch(()=>null);await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,summary(JSON.parse(bytes),bytes.length,bundle?.size));const control=JSON.parse(await fs.readFile('.intake-state/control.json','utf8').catch(()=>'{}'));await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,'\nIncremental discovery (this run):\n```json\n'+JSON.stringify({metrics:control.metrics??'NOT_RECORDED',checkpoint:control.checkpoint,pending:control.pending?.length,reconcile:control.reconcile?.length,searchSaturated:control.saturated??false},null,2)+'\n```\n');}
 catch{await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,'Intake metrics unavailable; inspect the failed job.\n');}
}
