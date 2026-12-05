import test from 'node:test';
import assert from 'node:assert/strict';
import {incrementalCandidates,recent} from './incremental-discovery.mjs';
import {busy} from './skip-busy.mjs';
import {apiClient} from './intake.mjs';
const now=Date.UTC(2026,11,5,12);
test('daily reconciliation bounded to 25; fast path skips unchanged repo metadata',async()=>{
 const identities=Object.fromEntries(Array.from({length:1000},(_,i)=>['id'+i,{repoId:i,ownerId:i,repository:'owner/repo'+i}]));let calls=0;
 const api=async()=>{calls++;return {items:[],total_count:0}};const control={};
 const first=await incrementalCandidates(api,{identities},control,async()=>[],now);assert.equal(first.length,25);assert.equal(control.reconcile.length,975);
 const second=await incrementalCandidates(api,{identities},control,async()=>{throw Error('Full discovery repeated');},now+1800000);assert.equal(second.length,25);assert.equal(calls,2);
 const hit={id:1001,full_name:'owner/new',owner:{id:1001},pushed_at:'x',updated_at:'y'};
 const state={day:new Date(now).toISOString().slice(0,10),seen:{1001:JSON.stringify([hit.full_name,1001,'x','y'])}};
 assert.equal((await incrementalCandidates(async()=>({items:[hit],total_count:1}),{identities:{}},state,async()=>[],now)).length,0);
});
test('recent discovery uses pushed checkpoint and bounded sorted pagination; saturation visible',async()=>{const urls=[],control={checkpoint:now-1800000};await recent(async url=>{urls.push(decodeURIComponent(url));return {total_count:2000,items:[]};},control,now);assert.equal(urls.length,5);assert.ok(urls.every(u=>u.includes('sort=updated&order=desc')&&u.includes('pushed:')));assert.equal(control.page,6);await recent(async()=>({total_count:2000,items:[]}),control,now);assert.equal(control.saturated,true);});
test('ETag conditional GET reuses body and call budget stops before 401st fetch',async()=>{const original=globalThis.fetch;let count=0;const cache={},metrics={};globalThis.fetch=async(url,opts)=>{count++;if(count>1){assert.equal(opts.headers['If-None-Match'],'"fixture"');return new Response(null,{status:304});}return new Response(JSON.stringify({id:1}),{headers:{etag:'"fixture"'}});};try{const api=apiClient('',undefined,cache,metrics);for(let i=0;i<400;i++)assert.deepEqual(await api('/repos/owner/repo'),{id:1});await assert.rejects(api('/repos/owner/repo'),/400/);assert.equal(count,400);assert.equal(metrics.notModified,399);}finally{globalThis.fetch=original;}});
test('busy gate skips active publication but never waits for installation',()=>{assert.equal(busy([{name:'generate',status:'in_progress'}],['generate','publish']),true);assert.equal(busy([{name:'generate',status:'completed'},{name:'verify_installation (0)',status:'in_progress'}],['generate','publish']),false);});
