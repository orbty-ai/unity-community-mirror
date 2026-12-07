import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {names as naming} from './identity.mjs';
export const LIMITS={shards:4,perShard:8,bytes:25*1024*1024,time:600000,releaseTime:120000};
const hash=x=>createHash('sha256').update(x).digest('hex');
export const key=(e,fp)=>hash(JSON.stringify([e.id,e.release.version,e.release.contentHash,fp]));
export async function fingerprint(root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')){
 const files=[];async function walk(dir){for(const d of await fs.readdir(path.join(root,dir),{withFileTypes:true})){const n=dir+'/'+d.name;if(d.isDirectory())await walk(n);else if(d.isFile())files.push(n);else throw Error('Vendor symlink');}}
 await walk('vendor');files.push('scripts/verification.mjs','scripts/verify-catalog.mjs','scripts/identity.mjs','mirror-identity.json','mirror-identity.schema.json');
 const h=createHash('sha256');for(const n of files.sort())h.update(n+'\0'+hash(await fs.readFile(path.join(root,n)))+'\0');return h.digest('hex');
}
export function entries(catalog,locks){
 const index=new Map();for(const l of Object.values(locks)){const k=JSON.stringify([l.pluginId,l.version]);if(index.has(k))throw Error('Duplicate lock');index.set(k,l);}
 return catalog.plugins.flatMap(p=>p.releases.map(release=>{
  const l=index.get(JSON.stringify([p.id,release.version]));if(!l||l.commit!==release.commit||l.contentHash!==release.contentHash)throw Error('Immutable lock mismatch');
  const parts=p.source.ref.split('/');if(parts.length!==3)throw Error('Invalid tag');const ref=parts.slice(0,2).join('/')+'/'+release.version;
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/\d+\.\d+\.\d+$/.test(ref)||ref.includes('..'))throw Error('Unsafe tag');
  if(!/^[a-f0-9]{40}$/.test(release.commit)||!/^[a-f0-9]{64}$/.test(release.contentHash))throw Error('Invalid hash');
  return {id:p.id,source:{...p.source,ref},release};
 })).sort((a,b)=>key(a,'').localeCompare(key(b,'')));
}
export function plan(catalog,locks,state,fp,{event='schedule',full=false}={}){
 const all=entries(catalog,locks),valid=state?.version===1&&state.fingerprint===fp&&state.records&&typeof state.records==='object';
 const reset=Boolean(full&&valid&&!state.fullPending);
 const records=valid&&!reset?state.records:{};
 const pending=all.filter(e=>records[key(e,fp)]?.commit!==e.release.commit).sort((a,b)=>key(a,fp).localeCompare(key(b,fp)));
 const needsFull=full||!valid||state.fullPending===true,allowed=!needsFull||event!=='schedule';
 const offset=valid&&!reset&&state.cursor?pending.findIndex(e=>key(e,fp)>state.cursor):0;
 const ordered=offset>0?[...pending.slice(offset),...pending.slice(0,offset)]:pending;
 const chosen=allowed?ordered.slice(0,LIMITS.shards*LIMITS.perShard):[];
 return {fingerprint:fp,reset,persist:chosen.length>0||(!valid&&all.length===0),cursor:chosen.length?key(chosen.at(-1),fp):(state?.cursor??''),mode:needsFull?'full':'incremental',total:all.length,pending:pending.length,selected:chosen.length,deferred:!allowed&&pending.length>0,shards:Array.from({length:Math.ceil(chosen.length/LIMITS.perShard)},(_,id)=>({id,entries:chosen.slice(id*LIMITS.perShard,(id+1)*LIMITS.perShard)}))};
}
export function merge(catalog,locks,state,p,proofs){
 const records=!p.reset&&state?.fingerprint===p.fingerprint?{...state.records}:{};
 const allowed=new Map(p.shards.flatMap(s=>s.entries).map(e=>[key(e,p.fingerprint),e]));
 for(const proof of proofs){const e=allowed.get(proof.key);if(!e||proof.fingerprint!==p.fingerprint||proof.commit!==e.release.commit||proof.contentHash!==e.release.contentHash||proof.installed!==true)throw Error('Invalid proof');records[proof.key]={commit:proof.commit};}
 const left=entries(catalog,locks).filter(e=>records[key(e,p.fingerprint)]?.commit!==e.release.commit).length;
 return {version:1,fingerprint:p.fingerprint,cursor:p.cursor,fullPending:p.mode==='full'&&left>0,records};
}
async function read(n,fallback){try{return JSON.parse(await fs.readFile(n,'utf8'));}catch(e){if(fallback!==undefined&&(e.code==='ENOENT'||e instanceof SyntaxError))return fallback;throw e;}}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const catalog=await read(naming.catalog),locks=await read('releases.lock.json'),state=await read('verification-records.json',null),fp=await fingerprint();
 if(process.argv[2]==='merge'){
  const p=await read('/tmp/verification-plan.json');if(p.fingerprint!==fp)throw Error('Fingerprint changed');
  const proofs=[];for(const n of await fs.readdir('/tmp/proofs'))if(/^proof-\d+\.json$/.test(n))proofs.push(...await read('/tmp/proofs/'+n));
  await fs.writeFile('verification-records.json',JSON.stringify(merge(catalog,locks,state,p,proofs),null,2)+'\n');
 }else{
  const p=plan(catalog,locks,state,fp,{event:process.env.VERIFY_EVENT,full:process.env.VERIFY_FULL==='true'});
  await fs.writeFile('/tmp/verification-plan.json',JSON.stringify(p));
  if(process.env.GITHUB_OUTPUT)await fs.appendFile(process.env.GITHUB_OUTPUT,'matrix='+JSON.stringify({include:p.shards.map(s=>({shard:s.id}))})+'\nselected='+p.selected+'\npersist='+p.persist+'\n');
  const summary={mode:p.mode,total:p.total,pending:p.pending,selected:p.selected,deferred:p.deferred};console.log(JSON.stringify(summary));
  if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,'### Verification plan\n```json\n'+JSON.stringify(summary,null,2)+'\n```\nFull recovery never runs on schedule. Dispatch full_verify to resume (32 releases/batch).\n');
 }
}
