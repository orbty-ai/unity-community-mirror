import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import c from '../vendor/contracts.cjs';
import {incrementalCandidates,CALL_LIMIT} from './incremental-discovery.mjs';
import {checkPolicy} from './policy.mjs';
import {LIMITS,budget,fairOrder,resemblesOfficial} from './budgets.mjs';
import {names as naming} from './identity.mjs';
const product=naming.destination.visibleName, upstream=naming.origin.visibleName;
export const MIRROR=`https://github.com/${naming.repository}.git`;
export const CATALOG=`https://github.com/${naming.bindings.catalogRepository}.git`;
export const TOPIC=naming.destination.internalName+'-plugin';
const git=(cwd,...args)=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',maxBuffer:64*1024*1024,timeout:10000}).trim();
const objectBytes=root=>{const counts=Object.fromEntries(git(root,'count-objects','-v').split('\n').map(line=>line.split(': ')));return (Number(counts.size)+Number(counts['size-pack']))*1024;};
const json=async(p,fallback)=>{try{return JSON.parse(await fs.readFile(p,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
const write=(p,v)=>fs.writeFile(p,JSON.stringify(v,null,2)+'\n');
export function apiClient(token=process.env.GH_TOKEN,quota=budget(),cache={},metrics={}){
 let calls=0;metrics.calls=0;metrics.bytes=0;metrics.notModified=0;
 return async function api(route,{deadline=Infinity}={}){
  if(!route.startsWith('/')||route.startsWith('//'))throw Error('Invalid API route');
  for(let attempt=0;attempt<5;attempt++){
   quota.check();if(++calls>CALL_LIMIT)throw Error('API call budget exceeded: 400');metrics.calls=calls;
   if(Date.now()>=deadline)throw Error('Repository time budget exceeded');
   const r=await fetch('https://api.github.com'+route,{headers:{Accept:'application/vnd.github+json',...(cache[route]?.etag?{'If-None-Match':cache[route].etag}:{}),...(token?{Authorization:'Bearer '+token}:{})},signal:AbortSignal.timeout(Math.max(1,Math.min(60000,quota.remaining(),deadline-Date.now())))});
   metrics.remaining=r.headers.get('x-ratelimit-remaining');metrics.resource=r.headers.get('x-ratelimit-resource');
   if(r.status===304&&cache[route]){metrics.notModified++;return structuredClone(cache[route].body);}
   if(r.ok){const chunks=[];try{for await(const chunk of r.body){quota.bytes(chunk.length);metrics.bytes+=chunk.length;chunks.push(chunk);}}catch(e){await r.body.cancel().catch(()=>{});throw e;}const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!route.includes('/git/')&&!route.startsWith('/search/')&&r.headers.get('etag'))cache[route]={etag:r.headers.get('etag'),body};return body;}
   if([403,429,502,503].includes(r.status)){
    const reset=Number(r.headers.get('x-ratelimit-reset'))*1000-Date.now();
    const delay=Math.max(2000,Number(r.headers.get('retry-after'))*1000||0,r.headers.get('x-ratelimit-remaining')==='0'?reset:0);
    if(delay>Math.min(15000,quota.remaining(),deadline-Date.now()))throw Error('API rate limit: retry next scheduled run');
    await new Promise(resolve=>setTimeout(resolve,delay));continue;
   }
   throw Error('GitHub API '+r.status+' '+route);
  }
  throw Error('GitHub API retry budget exhausted');
 };
}
export async function discover(api,{pendingRanges=[],maxQueries=80}={}){
 const result=new Map(),heldRanges=[],ranges=pendingRanges.length?structuredClone(pendingRanges):[[Date.UTC(2007,0,1),Math.floor(Date.now()/1000)*1000]];
 let queries=0;
 while(ranges.length&&result.size<4000&&queries<maxQueries){
  const [start,end]=ranges.shift();
  const q=encodeURIComponent('topic:'+TOPIC+' is:public fork:true created:'+new Date(start).toISOString()+'..'+new Date(end).toISOString());
  const route='/search/repositories?q='+q+'&sort=created&order=asc&per_page=100&page=';
  const first=await api(route+'1');queries++;
  if(first.incomplete_results)throw Error('Incomplete GitHub search; no publication');
  if(first.total_count>1000){
   if(end-start<1000){heldRanges.push([start,end]);continue;}
   const mid=Math.floor((start+end)/2/1000)*1000;
   ranges.unshift([start,mid],[mid+1000,end]);continue;
  }
  if(queries+Math.ceil(first.total_count/100)-1>maxQueries){ranges.unshift([start,end]);break;}
  for(let page=1;page<=Math.ceil(first.total_count/100);page++){
   if(page>1)queries++;
   const data=page===1?first:await api(route+page);
   if(data.incomplete_results)throw Error('Incomplete search page');
   for(const r of data.items)result.set(r.id,r);
  }
 }
 const found=[...result.values()].sort((a,b)=>a.id-b.id);found.pendingRanges=ranges;found.heldRanges=heldRanges;return found;
}
async function tags(api,repo){
 const all=[];
 for(let page=1;;page++){
  const batch=await api('/repos/'+repo+'/tags?per_page=100&page='+page);
  all.push(...batch.filter(t=>/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(t.name)));
  if(batch.length<100)break;
  if(page>=100)throw Error('Tag budget exceeded');
 }
 return all.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}));
}
export async function materialize(api,repo,commit,dir){
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('Invalid commit');
 const tree=await api('/repos/'+repo+'/git/trees/'+commit+'?recursive=1');
 if(tree.truncated||tree.tree.length>10000)throw Error('Tree truncated or exceeds 10000 entries');
 const blobs=tree.tree.filter(e=>e.type!=='tree');
 if(blobs.length>2000)throw Error('File budget exceeded: 2000');
 let total=0;
 for(const e of blobs){
  if(e.type!=='blob'||!['100644','100755'].includes(e.mode))throw Error('Symlinks and submodules are not accepted');
  if(e.path.split('/').some(p=>!p||p==='.'||p==='..'||p.toLowerCase()==='.git')||e.path.includes('\\')||/[^\x20-\x7e]/.test(e.path)||e.path.length>512||e.path.split('/').length>32)throw Error('Unsafe file path');
  if(!Number.isSafeInteger(e.size)||e.size<0||e.size>5*1024*1024||(total+=e.size)>50*1024*1024)throw Error('Size limit: 5 MiB per file, 50 MiB per release');
 }
 // Download bounded batches; no author process, package script or build is executed.
 for(let offset=0;offset<blobs.length;offset+=12)await Promise.all(blobs.slice(offset,offset+12).map(async e=>{
  const b=await api('/repos/'+repo+'/git/blobs/'+e.sha);
  if(b.encoding!=='base64')throw Error('Unsupported blob encoding');
  const bytes=Buffer.from(b.content,'base64');
  if(bytes.subarray(0,100).toString().startsWith('version https://git-lfs.github.com/spec/v1'))throw Error('LFS pointers are not accepted; commit actual bytes');
  if(bytes.length!==e.size)throw Error('Blob size mismatch');
  const {createHash}=await import('node:crypto');
  if(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==e.sha)throw Error('Git blob hash mismatch');
  const file=path.join(dir,e.path);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes,{mode:e.mode==='100755'?0o755:0o644});
 }));
 return blobs;
}
export async function intake({root=process.cwd(),api,limits=LIMITS,incremental=false,control={}}={}){
 const quota=budget(limits);api??=apiClient(process.env.GH_TOKEN,quota,control.etags??=( {} ),control.metrics={});
 const state=await json(path.join(root,'snapshot.json'),{catalog:{catalogVersion:2,name:product+' Community Plugins',owner:naming.owner,plugins:[]},identities:{},locks:{},status:{},directory:{directoryVersion:1,plugins:[]}});
 const confirmations=await json(path.join(root,'identity-confirmations.json'),{});
 const found=incremental?await incrementalCandidates(api,state,control,discover):state.discoveryPending?.length?state.discoveryPending:await discover(api,{pendingRanges:state.discoveryRanges||[]});
 if(!incremental&&found.pendingRanges)state.discoveryRanges=found.pendingRanges;
 if(found.heldRanges?.length)state.status.__discovery__={state:'held',reason:'Search saturation within one second; other ranges continue',ranges:found.heldRanges};
 const candidates=new Map(incremental?[]:Object.values(state.identities).map(x=>[x.repoId,{id:x.repoId,full_name:x.repository,owner:{id:x.ownerId}}]));for(const hit of found)candidates.set(hit.id,hit);
 const discovered=[...candidates.values()],ordered=fairOrder(discovered,incremental?control.cursor||0:state.cursor||0),selected=ordered.slice(0,limits.repos),active=new Set();
 const selectedIds=new Set(selected.map(r=>r.id));
 const pending=found.filter(r=>!selectedIds.has(r.id)).map(r=>({id:r.id,full_name:r.full_name,owner:{id:r.owner?.id??r.id},...(r.signature?{signature:r.signature}:{})}));
 if(incremental){control.pending=pending;control.cursor=(control.cursor||0)+limits.repos;}else{state.discoveryPending=pending;state.cursor=(state.cursor||0)+limits.repos;}
 for(const id of state.active||[])if(!selectedIds.has(state.identities[id]?.repoId))active.add(id);
 const objects=Object.fromEntries(git(root,'count-objects','-v').split('\n').map(line=>line.split(': ')));
 let growth=0;let mirrorBytes=(Number(objects.size)+Number(objects['size-pack']))*1024;
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),naming.temp('intake')));
 try{
  for(const hit of selected){
   const name=hit.full_name;
   let id;
   const repoTemp=await fs.mkdtemp(path.join(temp,'repo-'));
   const deadline=Date.now()+limits.repoMilliseconds;
   const repoApi=async route=>{if(Date.now()>=deadline)throw Error('Repository time budget exceeded');return api(route,{deadline});};
   try{
    if(!/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(name))throw Error('Invalid repository name');
    quota.check();
    const repo=await repoApi('/repos/'+name);
    if(repo.private||!repo.topics?.includes(TOPIC)){state.status[name]={state:'rejected',reason:'Public repository with '+TOPIC+' topic required'};continue;}
    if(Object.values(state.identities).some(x=>x.repository===name&&x.repoId!==repo.id))throw Error('Deleted-and-recreated repository refused');
    if(repo.full_name!==name||repo.id!==hit.id)throw Error('Repository changed during discovery');
    for(const [boundId,bound] of Object.entries(state.identities))if(bound.repoId===repo.id&&(bound.repository!==name||bound.ownerId!==repo.owner.id)){
     const confirmed=confirmations[boundId];
     if(!confirmed||confirmed.repoId!==repo.id||confirmed.repository!==name||confirmed.ownerId!==repo.owner.id)throw Error('Repository rename/transfer held for maintainer confirmation');
    }
    const releases=await tags(repoApi,name);if(releases.filter(t=>!Object.values(state.locks).some(x=>x.repoId===repo.id&&x.version===t.name.slice(1))).length>32)throw Error('Repository new-release budget exceeded: 32; maintainer review required');if(!releases.length)throw Error('No vX.Y.Z version tag');
    const states=[];let repoBytes=0;
    const boundedApi=async route=>{const result=await repoApi(route);if(route.includes('/git/trees/')){repoBytes+=(result.tree||[]).reduce((n,e)=>n+(e.size||0),0);if(repoBytes>limits.repoBytes)throw Error('Repository byte budget exceeded: 50 MiB');}return result;};
    for(const tag of releases){
     const key=name+'@'+tag.name;
     try{
      const old=state.locks[key]||Object.values(state.locks).find(x=>x.repoId===repo.id&&x.version===tag.name.slice(1));
      if(old){
       id=old.pluginId;
       if(old.repoId!==repo.id)throw Error('Deleted-and-recreated repository refused');
       if(old.sourceCommit!==tag.commit.sha)throw Error('Moved tag refused: first seen wins');
       const ident=state.identities[id];
       if(ident.ownerId!==repo.owner.id)throw Error('Transferred publisher must publish a new version with its own identity after confirmation');
       if(ident.repository!==repo.full_name){
        const confirmed=confirmations[id];
        if(!confirmed||confirmed.repoId!==repo.id||confirmed.ownerId!==repo.owner.id||confirmed.repository!==name)throw Error('Repository rename/transfer held for maintainer confirmation');
        ident.repository=name;
       }
       active.add(id);states.push({tag:tag.name,state:'listed',pluginId:id});continue;
      }
      quota.release();
      if(git(root,'rev-parse','--is-shallow-repository')==='true'){
       execFileSync('git',['-C',root,'fetch','--unshallow','--tags','origin'],{timeout:Math.max(1,Math.min(120000,quota.remaining(),deadline-Date.now())),maxBuffer:1024*1024});mirrorBytes=objectBytes(root);
      }
      if(mirrorBytes+growth+limits.repoBytes>limits.mirrorBytes)throw Error('Mirror total size ceiling reached; no new releases admitted');
      const dir=await fs.mkdtemp(path.join(repoTemp,'tree-'));
      const blobs=await materialize(boundedApi,name,tag.commit.sha,dir);
      const size=blobs.reduce((n,b)=>n+b.size,0);if(growth+size>limits.bytes)throw Error('Mirror per-run growth budget exceeded');growth+=size;
      await checkPolicy(dir,blobs);
      const raw=await json(path.join(dir,naming.manifest),null);
      if(!raw)throw Error(product+' manifest missing: supply '+naming.manifest+'; '+upstream+' plugins are not converted');
      if(!raw.engines?.[naming.destination.internalName]||raw.engines?.[naming.origin.internalName])throw Error(product+' engines.'+naming.destination.internalName+' required; '+upstream+' format is not converted');
      const manifest=c.manifest.pluginManifestSchema.parse(raw);
      id=manifest.publisher+'.'+manifest.id;
      if(manifest.publisher&&manifest.publisher.toLowerCase()!==repo.owner.login.toLowerCase())throw Error('Publisher must equal GitHub repository owner');
      id=repo.owner.login.toLowerCase()+'.'+manifest.id;
      if(repo.owner.login.toLowerCase()!==naming.owner&&resemblesOfficial(repo.owner.login))throw Error('Publisher resembles reserved official identity; maintainer review required');
      if(manifest.version!==tag.name.slice(1))throw Error('Tag does not match manifest version');
      if(!manifest.license||!(await fs.stat(path.join(dir,'LICENSE')).catch(()=>null))?.isFile())throw Error('license field and LICENSE file required');
      if(manifest.repository&&manifest.repository.replace(/\.git$/,'')!=='https://github.com/'+name)throw Error('Declared manifest repository must equal the public GitHub source');
      const source={kind:'git',url:MIRROR,ref:repo.owner.login+'/'+repo.name+'/'+manifest.version};
      c.provenance.validateMarketplaceProvenance({source:{url:CATALOG}},{marketplace:{owner:naming.owner,plugins:[{id,source}]}});
      const previous=state.identities[id];
      if(previous){
       if(previous.repoId!==repo.id)throw Error('Identity already bound to another numeric repository id; recreated repository refused');
       if(previous.ownerId!==repo.owner.id||previous.repository!==name){
        const confirm=confirmations[id];
        if(!confirm||confirm.repoId!==repo.id||confirm.ownerId!==repo.owner.id||confirm.repository!==name)throw Error('Repository rename/transfer held for maintainer confirmation');
       }
      }
      if(Object.values(state.identities).some(x=>x.repository===name&&x.repoId!==repo.id))throw Error('Deleted-and-recreated repository refused');
      if(Object.values(state.locks).some(x=>x.pluginId===id&&x.version===manifest.version))throw Error('Version already frozen');
      const hashed=await c.hash.hashPluginTree(dir);if(!hashed.ok)throw Error(hashed.error);
      // Build a Git tree from exact blobs, bypassing .gitattributes, filters and hooks.
      const index=path.join(repoTemp,'index-'+Math.random().toString(16).slice(2));
      const env={...process.env,GIT_INDEX_FILE:index};
      const run=(args,input)=>{quota.check();if(Date.now()>deadline)throw Error('Repository time budget exceeded');return execFileSync('git',['-C',root,...args],{env,input,encoding:'utf8',timeout:Math.max(1,Math.min(10000,quota.remaining(),deadline-Date.now()))}).trim();};
      run(['read-tree','--empty']);
      for(const b of blobs){const hash=run(['hash-object','-w','--stdin'],await fs.readFile(path.join(dir,b.path)));run(['update-index','--add','--cacheinfo',b.mode+','+hash+','+b.path]);}
      const tree=run(['write-tree']);
      const commit=run(['commit-tree',tree,'-m','Freeze '+name+' '+tag.name]);
      const used=objectBytes(root);if(used>limits.mirrorBytes||used-mirrorBytes>limits.bytes)throw Error('Git storage growth or total ceiling exceeded; no new tag published');
      const record={...c.release.pluginCatalogReleaseEntry(manifest,{commit,contentHash:hashed.hash}),license:manifest.license,repository:'https://github.com/'+name};
      const result=await c.installer.installStagedPluginTree({pluginsDir:path.join(repoTemp,'profile-'+commit,'plugins'),stagingDir:dir,hostVersion:'1.5.2',identity:{pluginKey:id},resolvedCommit:commit,release:record,source:{kind:'marketplace',marketplace:{url:CATALOG,ref:'main',resolvedCommit:git(root,'rev-parse','HEAD')},plugin:source}});
      if(!result.ok)throw Error(result.error);
      const entry={id,source,ownerId:repo.owner.id,description:manifest.description||manifest.name,categories:[],releases:[record]};
      const check=c.catalog.pluginCatalogSchema.parse({...state.catalog,plugins:[entry]});
      if(check.plugins.length!==1||check.plugins[0].releases.length!==1)throw Error('Catalog parser dropped release');
      git(root,'check-ref-format','refs/tags/'+source.ref);
      try{git(root,'show-ref','--verify','refs/tags/'+source.ref);throw Error('Mirror tag already exists');}catch(e){if(!e.status)throw e;}
      git(root,'update-ref','refs/tags/'+source.ref,commit,'0000000000000000000000000000000000000000');
      const existing=state.catalog.plugins.find(p=>p.id===id);
      if(existing)existing.releases.unshift(record);else state.catalog.plugins.push(entry);
      state.identities[id]={repoId:repo.id,ownerId:repo.owner.id,repository:name,firstSeen:previous?.firstSeen||new Date().toISOString()};
      state.locks[key]={pluginId:id,version:manifest.version,repoId:repo.id,sourceCommit:tag.commit.sha,commit,contentHash:hashed.hash,firstSeen:new Date().toISOString()};
      active.add(id);states.push({tag:tag.name,state:'listed',pluginId:id});
     }catch(e){states.push({tag:tag.name,state:'rejected',reason:e.message.slice(0,3000)});}
    }
    if(incremental&&states.some(s=>/budget|rate limit/.test(s.reason||'')))control.pending.push(hit);
    else if(incremental&&hit.signature)(control.seen??={})[hit.id]=hit.signature;
    state.status[name]={repoId:repo.id,state:states.some(s=>s.state==='listed')?'listed':'rejected',releases:states};
    state.directory.plugins=state.directory.plugins.filter(p=>p.repository!==name);
    if(id&&active.has(id))state.directory.plugins.push({id,repository:name,stars:repo.stargazers_count||0,stats:null});
   }catch(e){if(incremental&&/budget|rate limit/.test(e.message))control.pending.push(hit);else if(incremental&&hit.signature)(control.seen??={})[hit.id]=hit.signature;state.status[name]={state:'rejected',reason:e.message.slice(0,3000)};if(/budget|ceiling/.test(e.message))for(const previousId of state.active||[])if(state.identities[previousId]?.repoId===hit.id)active.add(previousId);}finally{await fs.rm(repoTemp,{recursive:true,force:true});}
  }
  // Keep immutable history, but publish only repositories that still opt in.
  // Existing bindings are checked directly, even when a discovery slice omits them.
  state.active=[...active].sort();state.catalog.plugins.sort((a,b)=>a.id.localeCompare(b.id));
  state.directory.plugins.sort((a,b)=>a.id.localeCompare(b.id));
  await write(path.join(root,'snapshot.json'),state);
  return state;
 }finally{await fs.rm(temp,{recursive:true,force:true});}
}
if(process.argv[1]===new URL(import.meta.url).pathname){
 const file='.intake-state/control.json';const control=await json(file,{});
 try{await intake({incremental:true,control});}finally{
  await fs.mkdir('.intake-state',{recursive:true});
  // Disposable cache is bounded; immutable locks and identities always stay in Git.
  if(JSON.stringify(control.etags||{}).length>8*1024*1024)control.etags={};
  if(Object.keys(control.seen||{}).length>5000)control.seen={};
  await write(file,control);console.log(JSON.stringify({intakeMetrics:control.metrics,discoveryPending:control.pending?.length,reconciliationPending:control.reconcile?.length}));
 }
}
