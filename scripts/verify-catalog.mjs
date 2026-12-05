import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import c from '../vendor/contracts.cjs';
const catalog=c.catalog.pluginCatalogSchema.parse(JSON.parse(await fs.readFile('unity-catalog.json','utf8')));
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'unity-catalog-proof-'));
const run=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024}).trim();
try{
 const repo=path.join(temp,'mirror');run('clone','--bare','https://github.com/orbty-ai/unity-community-mirror.git',repo);
 const results=await Promise.all(catalog.plugins.flatMap(p=>p.releases.map(async r=>{
  if(!/^[a-f0-9]{40}$/.test(r.commit))throw Error('Invalid commit');
  const dir=path.join(temp,p.id,r.version);await fs.mkdir(dir,{recursive:true});
  execFileSync('tar',['-x','-C',dir],{input:execFileSync('git',['-C',repo,'archive',r.commit],{maxBuffer:64*1024*1024})});
  const result=await c.installer.installStagedPluginTree({pluginsDir:path.join(temp,'profile',p.id,r.version,'plugins'),stagingDir:dir,hostVersion:'1.5.2',identity:{pluginKey:p.id},resolvedCommit:r.commit,release:r,source:{kind:'marketplace',marketplace:{url:'https://github.com/orbty-ai/unity-community-plugins.git',ref:'main',resolvedCommit:run('rev-parse','HEAD')},plugin:p.source}});
  if(!result.ok)throw Error(p.id+': '+result.error);
  return {id:p.id,version:r.version,commit:r.commit,contentHash:result.contentHash,installed:true};
 })));
 await fs.writeFile('/tmp/installer-proof.json',JSON.stringify(results,null,2)+'\n');
 console.log(JSON.stringify(results));
}finally{await fs.rm(temp,{recursive:true,force:true});}
