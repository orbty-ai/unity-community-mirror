export const LIMITS=Object.freeze({repos:100, releases:64, bytes:100*1024*1024, milliseconds:600000, repoBytes:50*1024*1024, repoMilliseconds:120000, mirrorBytes:1024*1024*1024, discovery:5000});
import {names as naming} from './identity.mjs';
const official=naming.owner.toLowerCase().replace(/[^a-z0-9]/g,'');
export function resemblesOfficial(login){
 const a=login.toLowerCase().replace(/[^a-z0-9]/g,''),b=official;
 if(a===b)return true;if(Math.abs(a.length-b.length)>1)return false;
 let previous=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){const row=[i];for(let j=1;j<=b.length;j++)row[j]=Math.min(row[j-1]+1,previous[j]+1,previous[j-1]+(a[i-1]===b[j-1]?0:1));previous=row;}
 return previous[b.length]<=1;
}
export function budget(limits=LIMITS,now=Date.now){
 const started=now();let bytes=0,releases=0;
 return {check(){if(now()-started>=limits.milliseconds)throw Error('Global time budget exceeded');},bytes(n){this.check();if(!Number.isSafeInteger(n)||n<0||bytes+n>limits.bytes)throw Error('Global download byte budget exceeded');bytes+=n;},release(){this.check();if(releases>=limits.releases)throw Error('Global new-release budget exceeded');releases++;},remaining(){return Math.max(0,limits.milliseconds-(now()-started));}};
}
// One repository per numeric owner per round; cursor rotates owners across runs.
export function fairOrder(repos,cursor=0){
 const groups=new Map();for(const r of [...repos].sort((a,b)=>a.id-b.id)){const key=r.owner?.id??r.id;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);}
 const keys=[...groups.keys()].sort((a,b)=>a-b);if(!keys.length)return [];
 for(const key of keys){const group=groups.get(key),offset=Math.floor(cursor/keys.length)%group.length;groups.set(key,[...group.slice(offset),...group.slice(0,offset)]);}
 const rotated=[...keys.slice(cursor%keys.length),...keys.slice(0,cursor%keys.length)],out=[];
 for(let i=0;out.length<repos.length;i++)for(const key of rotated)if(groups.get(key)[i])out.push(groups.get(key)[i]);
 return out;
}
