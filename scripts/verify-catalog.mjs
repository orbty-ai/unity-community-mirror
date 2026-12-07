import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import c from '../vendor/contracts.cjs';
import {LIMITS,key,fingerprint} from './verification.mjs';
import {names as naming} from './identity.mjs';
const git=(root,args,opts={})=>execFileSync('git',['-C',root,...args],{maxBuffer:4*1024*1024,timeout:10000,...opts});
async function size(dir){let n=0;for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);n+=e.isDirectory()?await size(p):(await fs.stat(p)).size;}return n;}
export async function verifyShard(p,id,{remote=`https://github.com/${naming.repository}.git`,install=c.installer.installStagedPluginTree,limits=LIMITS,marketplaceCommit='0'.repeat(40)}={}){
 const shard=p.shards.find(s=>s.id===id);if(!shard||shard.entries.length>limits.perShard)throw Error('Invalid shard');
 const start=Date.now();let packBytes=0,treeBytes=0;const proofs=[],failures=[];
 for(const e of shard.entries){
  if(Date.now()-start>=limits.time)break;
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),naming.temp('proof')));
  const repo=path.join(temp,'repo');
  try{
   const dir=path.join(temp,'stage');await fs.mkdir(repo);await fs.mkdir(dir);git(repo,['init','--bare']);
   const ref='refs/tags/'+e.source.ref;git(repo,['check-ref-format',ref]);const remaining=limits.bytes-packBytes;if(remaining<1024)break;
   // Linux bash RLIMIT_FSIZE caps each fetched pack; arguments never interpolate author data.
   execFileSync('bash',['-c','ulimit -f "$1"; shift; exec git "$@"','bounded-fetch',String(Math.floor(remaining/1024)),'-C',repo,'-c','fetch.unpackLimit=0','fetch','--depth=1','--no-tags',remote,ref],{timeout:Math.min(limits.releaseTime,limits.time-(Date.now()-start)),maxBuffer:1024*1024});
   if(packBytes+await size(path.join(repo,'objects'))>limits.bytes)throw Error('Pack byte budget');
   const commit=git(repo,['rev-parse','FETCH_HEAD^{commit}']).toString().trim();if(commit!==e.release.commit)throw Error('Moved mirror tag');
   const rows=git(repo,['ls-tree','-rlz',commit]).toString().split('\0').filter(Boolean);if(rows.length>2000)throw Error('File budget');
   const blobs=rows.map(row=>{const m=/^(100644|100755) blob ([a-f0-9]{40}) +(\d+)\t(.+)$/.exec(row);if(!m)throw Error('Unsupported tree entry');const name=m[4];if(/[^\x20-\x7e]/.test(name)||name.includes('\\')||name.length>512||name.startsWith('/')||name.split('/').some(p=>!p||p==='.'||p==='..'||p.toLowerCase()==='.git')||name.split('/').length>32)throw Error('Unsafe path');return {name,oid:m[2],bytes:Number(m[3]),mode:m[1]};});
   const bytes=blobs.reduce((n,b)=>n+b.bytes,0);if(treeBytes+bytes>limits.bytes)throw Error('Tree byte budget');treeBytes+=bytes;
   for(const b of blobs){if(b.bytes>5*1024*1024)throw Error('Blob budget');if(Date.now()-start>=limits.time)throw Error('Time budget');const dest=path.join(dir,b.name);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,git(repo,['cat-file','blob',b.oid],{maxBuffer:5*1024*1024+1}),{mode:b.mode==='100755'?0o755:0o644});}
   const r=await install({pluginsDir:path.join(temp,'profile','plugins'),stagingDir:dir,hostVersion:'1.5.3',identity:{pluginKey:e.id},resolvedCommit:commit,release:e.release,source:{kind:'marketplace',marketplace:{url:`https://github.com/${naming.bindings.catalogRepository}.git`,ref:'main',resolvedCommit:marketplaceCommit},plugin:e.source}});
   if(!r.ok||r.contentHash!==e.release.contentHash)throw Error(r.error||'Hash mismatch');proofs.push({key:key(e,p.fingerprint),fingerprint:p.fingerprint,commit,contentHash:r.contentHash,installed:true});
  }catch(err){failures.push({key:key(e,p.fingerprint),error:err.message.slice(0,500)});}finally{packBytes+=await size(path.join(repo,'objects')).catch(()=>0);await fs.rm(temp,{recursive:true,force:true});}
 }
 return {proofs,failures,packBytes,treeBytes,milliseconds:Date.now()-start};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const p=JSON.parse(await fs.readFile('/tmp/verification-plan.json','utf8'));if(p.fingerprint!==await fingerprint())throw Error('Fingerprint mismatch');
 const id=Number(process.env.VERIFY_SHARD),r=await verifyShard(p,id,{marketplaceCommit:git('.',['rev-parse','HEAD']).toString().trim()});
 await fs.writeFile('/tmp/proof-'+id+'.json',JSON.stringify(r.proofs));
 if(process.env.GITHUB_STEP_SUMMARY)await fs.appendFile(process.env.GITHUB_STEP_SUMMARY,'```json\n'+JSON.stringify({...r,proofs:r.proofs.length},null,2)+'\n```\n');
 console.log(JSON.stringify({...r,proofs:r.proofs.length}));if(process.env.GITHUB_OUTPUT)await fs.appendFile(process.env.GITHUB_OUTPUT,'failed='+r.failures.length+'\n');
}
