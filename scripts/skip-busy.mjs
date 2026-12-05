import {pathToFileURL} from 'node:url';
import fs from 'node:fs/promises';
export function busy(jobs,names){return jobs.some(j=>names.includes(j.name)&&j.status!=='completed');}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href&&process.env.GITHUB_OUTPUT){
 const repo=process.env.GITHUB_REPOSITORY,id=Number(process.env.GITHUB_RUN_ID),workflow=process.env.BUSY_WORKFLOW,names=process.env.BUSY_JOBS.split(',');
 const get=async route=>{const r=await fetch('https://api.github.com/repos/'+repo+route,{headers:{Authorization:'Bearer '+process.env.GH_TOKEN,Accept:'application/vnd.github+json'}});if(!r.ok)throw Error('Busy check HTTP '+r.status);return r.json();};
 const runs=await get('/actions/workflows/'+workflow+'/runs?status=in_progress&per_page=20');let idle=true;
 for(const run of runs.workflow_runs.filter(r=>r.id<id)){if(busy((await get('/actions/runs/'+run.id+'/jobs?per_page=100')).jobs,names)){idle=false;break;}}
 await fs.appendFile(process.env.GITHUB_OUTPUT,'idle='+idle+'\n');console.log(idle?'No older publisher active':'SKIPPED_BUSY: older publication is active');
}
