import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {intake,discover} from './intake.mjs';
import {generate} from './catalog.mjs';
const git=(root,...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
export async function fixture(owner='fixture-author'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'intake-test-'));git(root,'init');git(root,'config','user.name','Test');git(root,'config','user.email','test@example.invalid');git(root,'commit','--allow-empty','-m','initial');
 const repo={id:1234,owner:{id:5678,login:owner},name:'intake-fixture',full_name:owner+'/intake-fixture',topics:['weunity-plugin'],stargazers_count:0};
 const releases=[],objects=new Map();
 function add(version,{orca=false,omitDeprecated=false}={}){
  const manifest={manifestVersion:2,id:'intake-fixture',publisher:owner,name:'Intake Fixture',description:'Synthetic data-only test',version,execution:'data',license:'MIT',repository:'https://github.com/'+repo.full_name,engines:{weunity:'>=1.4.246'},contributes:{syntaxes:[{id:'fixture',title:'Fixture',scopeName:'source.fixture',path:'syntax.json',extensions:['.fixture']}]},capabilities:[]};
  if(omitDeprecated){delete manifest.publisher;delete manifest.repository;}
  const files={[orca?'orca-plugin.json':'unity-plugin.json']:JSON.stringify(manifest),'LICENSE':'MIT License\nCopyright fixture\n','syntax.json':JSON.stringify({scopeName:'source.fixture',patterns:[]})};
  const tree=Object.entries(files).map(([p,content])=>{const bytes=Buffer.from(content),sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');objects.set(sha,{encoding:'base64',content:bytes.toString('base64')});return {path:p,mode:'100644',type:'blob',sha,size:bytes.length};});
  const commit=createHash('sha1').update(JSON.stringify(tree)).digest('hex');objects.set(commit,{tree,truncated:false});releases.push({name:'v'+version,commit:{sha:commit}});return commit;
 }
 const api=async route=>{
  if(route.startsWith('/search/'))return {total_count:1,incomplete_results:false,items:[repo]};
  if(route==='/repos/'+repo.full_name)return repo;
  if(route.includes('/tags?'))return releases;
  const key=route.split('/').at(-1).split('?')[0];if(objects.has(key))return objects.get(key);throw Error('Unexpected route '+route);
 };
 return {root,repo,releases,objects,add,api,cleanup:()=>fs.rm(root,{recursive:true,force:true})};
}
test('positive pipeline: exact mirror bytes, real installer, new tag, idempotence, moved tag, revoke',async()=>{
 const f=await fixture();try{
  f.add('1.0.0',{omitDeprecated:true});const s=await intake(f);assert.equal(s.active.length,1,JSON.stringify(s.status));
  const p=s.catalog.plugins[0];assert.equal(git(f.root,'show',p.releases[0].commit+':LICENSE'),'MIT License\nCopyright fixture');
  const before=JSON.parse(await fs.readFile(path.join(f.root,'snapshot.json'),'utf8'));await intake(f);assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.root,'snapshot.json'),'utf8')),{...before,cursor:before.cursor+100});
  f.add('1.1.0');const next=await intake(f);assert.equal(next.catalog.plugins[0].releases.length,2);
  const kills={version:1,generatedAt:new Date().toISOString(),plugins:[]};const out=generate(next,kills);assert.equal(out['unity-catalog.json'].plugins.length,1);
  f.releases[0].commit.sha='f'.repeat(40);const moved=await intake(f);assert.match(moved.status[f.repo.full_name].releases[0].reason,/Moved tag/);
  kills.plugins.push({pluginKey:p.id,reason:'Fixture proof'});assert.equal(generate(next,kills)['unity-catalog.json'].plugins.length,0);
  assert.equal(Object.keys(generate(next,kills)['releases.lock.json']).length,2);
  const many=structuredClone(next);many.catalog.plugins[0].releases=Array.from({length:33},(_,i)=>({...p.releases[0],version:'2.0.'+(32-i)}));
  const capped=generate(many,{...kills,plugins:[]});assert.equal(capped['unity-catalog.json'].plugins[0].releases.length,32);assert.deepEqual(capped['releases.lock.json'],many.locks);
 }finally{await f.cleanup();}
});
test('reserved organization and Orca format are rejected',async()=>{
 await Promise.all(['orbty-ai','other-author'].map(async owner=>{
  const f=await fixture(owner);try{f.add('1.0.0',{orca:owner==='other-author'});const s=await intake(f);assert.equal(s.active.length,0);assert.match(s.status[f.repo.full_name].releases[0].reason,owner==='orbty-ai'?/reserved/:/Orca/);}finally{await f.cleanup();}
 }));
});
test('numeric identity survives rename confirmation and refuses recreation',async()=>{
 const f=await fixture();try{
  f.add('1.0.0');const first=await intake(f);const id=first.active[0];
  f.repo.name='renamed';f.repo.full_name='fixture-author/renamed';
  const held=await intake(f);assert.equal(held.active.length,0);assert.match(held.status[f.repo.full_name].reason,/held/);
  await fs.writeFile(path.join(f.root,'identity-confirmations.json'),JSON.stringify({[id]:{repoId:f.repo.id,ownerId:f.repo.owner.id,repository:f.repo.full_name}}));
  assert.deepEqual((await intake(f)).active,[id]);
  f.repo.id=999;const recreated=await intake(f);assert.equal(recreated.active.length,0);assert.match(recreated.status[f.repo.full_name].reason,/Deleted-and-recreated/);
 }finally{await f.cleanup();}
});
test('untrusted paths and altered blob bytes fail closed',async()=>{
 await Promise.all(['path','hash'].map(async kind=>{
  const f=await fixture();try{
   const commit=f.add('1.0.0'),entry=f.objects.get(commit).tree[0];
   if(kind==='path')entry.path='../../outside';else f.objects.get(entry.sha).content=Buffer.from('tampered').toString('base64');
   const s=await intake(f);assert.equal(s.active.length,0);assert.match(s.status[f.repo.full_name].releases[0].reason,kind==='path'?/Unsafe file path/:/Blob size mismatch|hash mismatch/);
  }finally{await f.cleanup();}
 }));
});
test('catalog CLI revokes from previous snapshot when mirror rewrites immutable locks',async()=>{
 const f=await fixture();try{
  f.add('1.0.0');const s=await intake(f),id=s.active[0];
  await fs.writeFile(path.join(f.root,'last-snapshot.json'),JSON.stringify(s));
  await fs.writeFile(path.join(f.root,'kill-list.json'),JSON.stringify({version:1,generatedAt:new Date().toISOString(),plugins:[{pluginKey:id,reason:'Revoke despite mirror failure'}]}));
  await fs.writeFile(path.join(f.root,'delisted.json'),'[]');
  const loader=path.join(f.root,'fetch-fixture.mjs');
  await fs.writeFile(loader,'globalThis.fetch=async()=>({ok:true,text:async()=>'+JSON.stringify(JSON.stringify({...s,locks:{}}))+'});');
  execFileSync(process.execPath,['--import',loader,new URL('./catalog.mjs',import.meta.url).pathname],{cwd:f.root});
  assert.equal(JSON.parse(await fs.readFile(path.join(f.root,'unity-catalog.json'))).plugins.length,0);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.root,'releases.lock.json'))),s.locks);
 }finally{await f.cleanup();}
});
test('discovery paginates beyond 100 and refuses incomplete search',async()=>{
 const routes=[];
 const found=await discover(async route=>{
  routes.push(route);assert.match(decodeURIComponent(route),/topic:weunity-plugin is:public fork:true/);
  const page=Number(new URL('https://api.github.com'+route).searchParams.get('page'));
  return {total_count:101,incomplete_results:false,items:Array.from({length:page===1?100:1},(_,i)=>({id:(page-1)*100+i,full_name:'author/repo-'+((page-1)*100+i)}))};
 });
 assert.equal(routes.length,2);assert.equal(found.length,101);
 await assert.rejects(discover(async()=>({total_count:1,incomplete_results:true,items:[]})),/Incomplete/);
});

test('repository release flood is rejected before downloading trees',async()=>{const f=await fixture();try{for(let i=0;i<33;i++)f.add('1.0.'+i);const s=await intake(f);assert.equal(s.active.length,0);assert.match(s.status[f.repo.full_name].reason,/new-release budget/);}finally{await f.cleanup();}});
test('incremental unchanged snapshot is byte-identical; new push and daily topic removal',async()=>{
 const f=await fixture();const control={};try{
  f.add('1.0.0');await intake({...f,incremental:true,control});const before=await fs.readFile(path.join(f.root,'snapshot.json'),'utf8');
  await intake({...f,incremental:true,control});assert.equal(await fs.readFile(path.join(f.root,'snapshot.json'),'utf8'),before);
  f.add('1.1.0');f.repo.pushed_at=new Date().toISOString();const added=await intake({...f,incremental:true,control});assert.equal(added.catalog.plugins[0].releases.length,2);
  f.repo.topics=[];control.day='previous-day';const removed=await intake({...f,incremental:true,control});assert.equal(removed.active.length,0);
 }finally{await f.cleanup();}
});
test('unchanged rejected author is not re-read every fast tick',async()=>{const f=await fixture();const control={};let reads=0;const api=async r=>{if(r==='/repos/'+f.repo.full_name)reads++;return f.api(r);};try{await intake({...f,api,incremental:true,control});await intake({...f,api,incremental:true,control});assert.equal(reads,1);}finally{await f.cleanup();}});
test('shallow poll fetches full history before freezing a new release',async()=>{const f=await fixture(),clone=await fs.mkdtemp(path.join(os.tmpdir(),'shallow-intake-'));try{f.add('1.0.0');execFileSync('git',['clone','--depth=1','file://'+f.root,clone]);git(clone,'config','user.name','Fixture');git(clone,'config','user.email','fixture@example.invalid');assert.equal(git(clone,'rev-parse','--is-shallow-repository'),'true');const result=await intake({root:clone,api:f.api});assert.equal(result.active.length,1,JSON.stringify(result.status));assert.equal(git(clone,'rev-parse','--is-shallow-repository'),'false');}finally{await f.cleanup();await fs.rm(clone,{recursive:true,force:true});}});
