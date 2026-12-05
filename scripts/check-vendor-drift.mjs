import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
// Run in the private app's CI, with its source checkout as argv[2]. No private token in public CI.
const root=process.argv[2];if(!root)throw Error('Usage: node check-vendor-drift.mjs APP_CHECKOUT');
const spec=JSON.parse(await fs.readFile(new URL('../vendor/sources.json',import.meta.url)));
const differences=[];await Promise.all(Object.entries(spec.files).map(async([name,expected])=>{
 if(name.includes('..')||name.startsWith('/'))throw Error('Unsafe source path');
 const actual=createHash('sha256').update(await fs.readFile(root+'/'+name)).digest('hex');
 if(actual!==expected)differences.push({name,expected,actual});
}));
console.log(JSON.stringify({commit:execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),files:Object.keys(spec.files).length,differences},null,2));
if(differences.length)process.exitCode=1;
