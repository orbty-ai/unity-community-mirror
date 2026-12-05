import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './intake.test.mjs';
import {intake,materialize} from './intake.mjs';
import {budget,LIMITS,fairOrder} from './budgets.mjs';
test('global byte, release and time ceilings are hard boundaries',()=>{
 let clock=0;const q=budget({...LIMITS,bytes:10,releases:1,milliseconds:10},()=>clock);
 q.bytes(10);assert.throws(()=>q.bytes(1),/byte budget/);q.release();assert.throws(()=>q.release(),/release budget/);clock=10;assert.throws(()=>q.check(),/time budget/);
});
test('numeric owner round robin and rotation defeat repository floods',()=>{
 const repos=Array.from({length:1000},(_,i)=>({id:i+1,owner:{id:1}}));repos.push({id:2000,owner:{id:2}});
 assert.equal(fairOrder(repos)[1].owner.id,2);assert.equal(fairOrder(repos,1)[0].owner.id,2);assert.deepEqual(fairOrder(repos),fairOrder([...repos].reverse()));
});
test('hostile trees are rejected before unsafe writes',{concurrency:true},async t=>{
 await Promise.all(['symlink','submodule','rtl','homoglyph','absolute','traversal','deep','wide','lfs'].map(kind=>t.test(kind,async()=>{
  const f=await fixture();try{const commit=f.add('1.0.0'),tree=f.objects.get(commit).tree,e=tree[0];
   if(kind==='symlink')e.mode='120000';if(kind==='submodule')e.type='commit';
   if(kind==='rtl')e.path='x\u202efile';if(kind==='homoglyph')e.path='а.txt';if(kind==='absolute')e.path='/tmp/escape';if(kind==='traversal')e.path='../escape';if(kind==='deep')e.path='a/'.repeat(33)+'x';if(kind==='wide')while(tree.length<2001)tree.push({...e,path:'x'+tree.length});
   if(kind==='lfs'){const bytes=Buffer.from('version https://git-lfs.github.com/spec/v1\n');e.size=bytes.length;f.objects.get(e.sha).content=bytes.toString('base64');}
   await assert.rejects(materialize(f.api,f.repo.full_name,commit,f.root),/Unsafe|Symlinks|File budget|LFS/);
  }finally{await f.cleanup();}
 })))
});
test('private, deleted, removed tag and re-push preserve immutable locks',async()=>{
 const f=await fixture();try{f.add('1.0.0');const s=await intake(f);f.repo.private=true;assert.equal((await intake(f)).active.length,0);f.repo.private=false;
 const original=f.releases.pop();assert.equal((await intake(f)).active.length,0);f.releases.push(original);assert.deepEqual((await intake(f)).active,s.active);
 const deleted=await intake({...f,api:async route=>{if(route==='/repos/'+f.repo.full_name)throw Error('GitHub API 404');return f.api(route);}});assert.equal(deleted.active.length,0);assert.deepEqual(deleted.locks,s.locks);
 }finally{await f.cleanup();}
});
test('transfer and community identity collision held; fork has independent numeric owner',async()=>{
 const f=await fixture();try{f.add('1.0.0');const s=await intake(f);f.repo.owner.id++;assert.match((await intake(f)).status[f.repo.full_name].reason,/held/);f.repo.owner.id--;f.repo.id++;assert.match((await intake(f)).status[f.repo.full_name].reason,/recreated/);f.repo.id--;f.repo.fork=true;assert.deepEqual((await intake(f)).active,s.active);}finally{await f.cleanup();}
});
test('mirror total ceiling refuses new content while preserving existing releases',async()=>{
 const f=await fixture();try{f.add('1.0.0');const s=await intake(f);f.add('1.1.0');const next=await intake({...f,limits:{...LIMITS,mirrorBytes:0}});assert.deepEqual(next.active,s.active);assert.equal(Object.keys(next.locks).length,1);assert.match(next.status[f.repo.full_name].releases[1].reason,/ceiling/);}finally{await f.cleanup();}
});
