import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
test('all recorded sources and bundle match; vocabulary mutation fails with repair command',async()=>{
 const vendor=new URL('../vendor/',import.meta.url),spec=JSON.parse(await fs.readFile(new URL('sources.json',vendor)));
 assert.equal(Object.keys(spec.files).length,139);
 // The sync engine directory as vendored (app-layout.mjs finds it in the app); never this mirror's own name.
 const syncRoot=Object.keys(spec.files).map((p)=>p.match(/^scripts\/([^/]+)\/upstream-sync\//)?.[1]).find(Boolean);assert.ok(syncRoot,"vendored sync engine directory");
 for (const name of ["generic-rename-path-plan.mjs", "generic-rename-identities.mjs", "generic-rename-scan.mjs", "tree-store.mjs", "git-process.mjs", "tree-entries.mjs", "merge-limits.json"]) assert.ok(spec.files["scripts/"+syncRoot+"/upstream-sync/port/"+name]);
 assert.ok(spec.files["src/shared/plugins/catalog/plugin-mirror-revision.ts"]);
 assert.equal(createHash('sha256').update(await fs.readFile(new URL('contracts.cjs',vendor))).digest('hex'),spec.bundleHash);
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vendor-drift-proof-'));
 try{
  await Promise.all(Object.entries(spec.files).map(async([p,hash])=>{const bytes=await fs.readFile(new URL(p,vendor));assert.equal(createHash('sha256').update(bytes).digest('hex'),hash,p);await fs.mkdir(path.dirname(path.join(root,p)),{recursive:true});await fs.writeFile(path.join(root,p),bytes);}));
  // The checker finds the core schema in the app checkout; without the real one, the frozen projection stands in.
  const target=path.join(root,"scripts",syncRoot,"rename-core/INPUTS/inputs.schema.json");await fs.mkdir(path.dirname(target),{recursive:true});
  if(process.env.APP_CORE_SCHEMA)await fs.copyFile(process.env.APP_CORE_SCHEMA,target);
  else await fs.writeFile(target,JSON.stringify({$defs:{identity:{properties:JSON.parse(await fs.readFile(new URL('./core-identity-contract.json',import.meta.url),'utf8'))}}}));
  execFileSync('git',['init',root]);execFileSync('git',['-C',root,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','--allow-empty','-m','fixture']);
  const checker=new URL('./check-vendor-drift.mjs',import.meta.url).pathname;
  assert.equal(spawnSync(process.execPath,[checker,root]).status,0);
  await fs.appendFile(path.join(root,'scripts',syncRoot,'upstream-sync/port/generic-rename.json'),' ');
  const result=spawnSync(process.execPath,[checker,root],{encoding:'utf8'});assert.equal(result.status,1);assert.match(result.stderr,/node scripts\/vendor.mjs/);assert.match(result.stdout,/generic-rename.json/);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
