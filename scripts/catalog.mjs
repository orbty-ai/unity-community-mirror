import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import c from '../vendor/contracts.cjs';
import {names as naming} from './identity.mjs';
export function generate(snapshot,kills,delisted=[]){
 const parsed=c.kill.pluginKillListSchema.parse(kills);
 if(parsed.plugins.length!==kills.plugins.length||c.kill.isPluginKillListTooFarInFuture(parsed))throw Error('Invalid kill list');
 const blocked=new Set([...parsed.plugins.map(p=>p.pluginKey),...delisted]);
 const catalog={...snapshot.catalog,plugins:snapshot.catalog.plugins.filter(p=>snapshot.active.includes(p.id)&&!blocked.has(p.id)).map(p=>({...p,releases:p.releases.slice(0,32)}))};
 const validated=c.catalog.pluginCatalogSchema.parse(catalog);
 if(validated.plugins.length!==catalog.plugins.length||validated.plugins.some((p,i)=>p.releases.length!==catalog.plugins[i].releases.length))throw Error('Catalog parser dropped data');
 c.provenance.validateMarketplaceProvenance({source:{url:`https://github.com/${naming.bindings.catalogRepository}.git`}},{marketplace:validated});
 const marketplace={name:catalog.name,owner:catalog.owner,plugins:catalog.plugins.map(p=>({id:p.id,source:{...p.source,ref:p.releases[0].commit},description:p.description}))};
 c.marketplace.pluginMarketplaceSchema.parse(marketplace);
 const status=structuredClone(snapshot.status);
 for(const repo of Object.values(status))for(const release of repo.releases||[])if(blocked.has(release.pluginId)){release.state='rejected';release.reason='Delisted or revoked by maintainer';repo.state='rejected';}
 return {[naming.catalog]:catalog,[naming.marketplace]:marketplace,'identities.json':snapshot.identities,'releases.lock.json':snapshot.locks,'status.json':status,'directory.json':{...snapshot.directory,plugins:snapshot.directory.plugins.filter(p=>catalog.plugins.some(x=>x.id===p.id))}};
}
if(process.argv[1]===new URL(import.meta.url).pathname){
 const kills=JSON.parse(await fs.readFile('kill-list.json','utf8'));
 const delisted=JSON.parse(await fs.readFile('delisted.json','utf8'));
 const previous=JSON.parse(await fs.readFile('last-snapshot.json','utf8'));
 let snapshot;
 try{
  const r=await fetch(`https://raw.githubusercontent.com/${naming.repository}/main/snapshot.json`,{signal:AbortSignal.timeout(60000)});
  if(!r.ok)throw Error('Mirror HTTP '+r.status);
  const text=await r.text();if(text.length>32*1024*1024)throw Error('Snapshot too large');snapshot=JSON.parse(text);
  for(const [key,lock] of Object.entries(previous.locks))if(JSON.stringify(snapshot.locks[key])!==JSON.stringify(lock))throw Error('Release lock rollback or rewrite');
  for(const [key,identity] of Object.entries(previous.identities))if(snapshot.identities[key]?.repoId!==identity.repoId||snapshot.identities[key]?.ownerId!==identity.ownerId)throw Error('Numeric identity rollback or rewrite');
  generate(snapshot,kills,delisted);
 }catch(e){console.error('Mirror unavailable or invalid; independently apply local revocations:',e.message);snapshot=previous;}
 await fs.writeFile('/tmp/catalog-source.txt',createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'));
 const files=generate(snapshot,kills,delisted);
 for(const [name,value] of Object.entries(files))await fs.writeFile(name,JSON.stringify(value,null,2)+'\n');
 await fs.writeFile('last-snapshot.json',JSON.stringify(snapshot,null,2)+'\n');
}
