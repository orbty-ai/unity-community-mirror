import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import c from '../vendor/contracts.cjs';
import {plan,merge,key,fingerprint} from './verification.mjs';
import {verifyShard} from './verify-catalog.mjs';
import {generate} from './catalog.mjs';
function fixture(n){const plugins=[],locks={};for(let i=0;i<n;i++){const id='author.plugin'+i,r={version:'1.0.0',commit:'a'.repeat(40),contentHash:'b'.repeat(64)};plugins.push({id,source:{kind:'git',url:'https://github.com/orbty-ai/unity-community-mirror.git',ref:'author/repo'+i+'/1.0.0'},releases:[r]});locks[i]={pluginId:id,...r};}return {catalog:{plugins},locks};}
const proof=(e,fp)=>({key:key(e,fp),fingerprint:fp,commit:e.release.commit,contentHash:e.release.contentHash,installed:true});
function complete(f,fp='fp'){let state=null;for(;;){const p=plan(f.catalog,f.locks,state,fp,{event:'workflow_dispatch'});state=merge(f.catalog,f.locks,state,p,p.shards.flatMap(s=>s.entries.map(e=>proof(e,fp))));if(!state.fullPending)return state;}}
test('unchanged 0/100/1000 catalogs verify zero; measured planner only',()=>{for(const n of [0,100,1000]){const f=fixture(n),state=complete(f),start=performance.now(),p=plan(f.catalog,f.locks,state,'fp');assert.equal(p.selected,0);console.log(JSON.stringify({scenario:n,plannerMs:performance.now()-start,recordBytes:Buffer.byteLength(JSON.stringify(state)),installs:p.selected}));}});
test('one new release verifies exactly one and checks locks',()=>{const a=fixture(100),s=complete(a),b=fixture(101),p=plan(b.catalog,b.locks,s,'fp');assert.equal(p.mode,'incremental');assert.equal(p.selected,1);b.locks[100].commit='c'.repeat(40);assert.throws(()=>plan(b.catalog,b.locks,s,'fp'),/lock/);});
test('fingerprint change and lost/corrupt record defer schedule; full is sharded/resumable',()=>{const f=fixture(1000);for(const s of [null,{},complete(f)]){const fp='new';const scheduled=plan(f.catalog,f.locks,s,fp);assert.equal(scheduled.selected,0);assert.equal(scheduled.deferred,true);const p=plan(f.catalog,f.locks,s,fp,{event:'push'});assert.equal(p.selected,32);assert.equal(p.shards.length,4);assert.ok(p.shards.every(s=>s.entries.length===8));const next=merge(f.catalog,f.locks,s,p,p.shards[0].entries.map(e=>proof(e,fp)));assert.equal(next.fullPending,true);assert.equal(plan(f.catalog,f.locks,next,fp).selected,0);const resumed=plan(f.catalog,f.locks,next,fp,{event:'workflow_dispatch'});assert.equal(resumed.pending,992);assert.ok(!resumed.shards.flatMap(s=>s.entries).some(e=>next.records[key(e,fp)]));}});
test('fingerprint changes on verifier source and actual vendor bytes',async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'fingerprint-'));try{await fs.mkdir(path.join(root,'vendor'));await fs.mkdir(path.join(root,'scripts'));for(const n of ['vendor/a','scripts/verification.mjs','scripts/verify-catalog.mjs'])await fs.writeFile(path.join(root,n),'a');const a=await fingerprint(root);await fs.writeFile(path.join(root,'vendor/a'),'b');const b=await fingerprint(root);assert.notEqual(a,b);await fs.writeFile(path.join(root,'scripts/verify-catalog.mjs'),'b');assert.notEqual(b,await fingerprint(root));}finally{await fs.rm(root,{recursive:true,force:true});}});
test('real shallow tag fetch and installer, moved tag/failure, independent revocation',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'verification-integration-'));const git=(...a)=>execFileSync('git',['-C',root,...a],{encoding:'utf8'}).trim();
 try{
  git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  const manifest={manifestVersion:2,id:'fixture',publisher:'author',name:'Fixture',description:'Synthetic',version:'1.0.0',execution:'data',license:'MIT',repository:'https://github.com/author/repo',engines:{weunity:'>=1.4.246'},contributes:{syntaxes:[{id:'fixture',title:'Fixture',scopeName:'source.fixture',path:'syntax.json',extensions:['.fixture']}]},capabilities:[]};
  await fs.writeFile(path.join(root,'unity-plugin.json'),JSON.stringify(manifest));await fs.writeFile(path.join(root,'syntax.json'),JSON.stringify({scopeName:'source.fixture',patterns:[]}));
  const h=await c.hash.hashPluginTree(root);assert.equal(h.ok,true);git('add','.');git('commit','-m','fixture');const commit=git('rev-parse','HEAD');git('tag','author/repo/1.0.0');
  const f=fixture(1),plugin=f.catalog.plugins[0];plugin.id='author.fixture';plugin.source.ref='author/repo/1.0.0';plugin.releases=[{...c.release.pluginCatalogReleaseEntry(c.manifest.pluginManifestSchema.parse(manifest),{commit,contentHash:h.hash}),license:'MIT',repository:manifest.repository}];f.locks[0]={pluginId:plugin.id,...plugin.releases[0]};
  const p=plan(f.catalog,f.locks,null,'fp',{event:'workflow_dispatch'}),result=await verifyShard(p,0,{remote:'file://'+root});assert.equal(result.failures.length,0,JSON.stringify(result));assert.equal(result.proofs.length,1);assert.ok(result.packBytes>0);console.log(JSON.stringify({integrationBytes:result.packBytes,treeBytes:result.treeBytes,installerMs:result.milliseconds}));
  const state=merge(f.catalog,f.locks,null,p,result.proofs);assert.equal(plan(f.catalog,f.locks,state,'fp').selected,0);
  const failed=await verifyShard(p,0,{remote:'file://'+root,install:async()=>({ok:false,error:'Forced installer failure'})});assert.equal(failed.proofs.length,0);assert.equal(failed.failures.length,1);
  const snapshot={catalog:{catalogVersion:2,name:'Community',owner:'orbty-ai',plugins:[plugin]},active:[plugin.id],status:{},locks:f.locks,identities:{},directory:{plugins:[]}};
  // Catalog generation never consumes verifier state or outcome.
  const kills={version:1,generatedAt:new Date().toISOString(),plugins:[{pluginKey:plugin.id,reason:'Fixture revocation'}]};assert.equal(generate(snapshot,kills)['unity-catalog.json'].plugins.length,0);
  git('commit','--allow-empty','-m','moved');git('tag','-f','author/repo/1.0.0');const moved=await verifyShard(p,0,{remote:'file://'+root});assert.match(moved.failures[0].error,/Moved/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('failed releases rotate instead of starving later full-verification shards',()=>{const f=fixture(100),p=plan(f.catalog,f.locks,null,'fp',{event:'workflow_dispatch'});const state=merge(f.catalog,f.locks,null,p,[]);const next=plan(f.catalog,f.locks,state,'fp',{event:'workflow_dispatch'});const before=new Set(p.shards.flatMap(s=>s.entries).map(e=>key(e,'fp')));assert.ok(next.shards.flatMap(s=>s.entries).every(e=>!before.has(key(e,'fp'))));});
test('explicit manual full run resets completed proofs once, then resumes them',()=>{const f=fixture(100),state=complete(f),p=plan(f.catalog,f.locks,state,'fp',{event:'workflow_dispatch',full:true});assert.equal(p.reset,true);assert.equal(p.selected,32);const next=merge(f.catalog,f.locks,state,p,p.shards.flatMap(s=>s.entries.map(e=>proof(e,'fp'))));assert.equal(next.fullPending,true);assert.equal(Object.keys(next.records).length,32);const resumed=plan(f.catalog,f.locks,next,'fp',{event:'workflow_dispatch',full:true});assert.equal(resumed.reset,false);assert.equal(resumed.pending,68);});
