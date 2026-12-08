import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {names as naming} from './identity.mjs';
import {appLayout} from './app-layout.mjs';
// Run in the private app's CI, with its source checkout as argv[2]. No private token in public CI.
const root=process.argv[2];const {NODE_TEST_CONTEXT,...parentEnv}=process.env;if(!root)throw Error('Usage: node check-vendor-drift.mjs APP_CHECKOUT');
execFileSync(process.execPath, ["--test", new URL("./projection.test.mjs", import.meta.url).pathname], {stdio: "inherit", env: {...parentEnv, APP_CORE_SCHEMA: root+"/"+appLayout(root).coreSchema}});
const spec=JSON.parse(await fs.readFile(new URL('../vendor/sources.json',import.meta.url)));
const differences=[];await Promise.all(Object.entries(spec.files).map(async([name,expected])=>{
 if(name.includes('..')||name.startsWith('/'))throw Error('Unsafe source path');
 const actual=createHash('sha256').update(await fs.readFile(root+'/'+name)).digest('hex');
 if(actual!==expected)differences.push({name,expected,actual});
}));
console.log(JSON.stringify({commit:execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),files:Object.keys(spec.files).length,differences},null,2));
if(differences.length){
 console.error('Vendor drift blocks this app revision. In the '+naming.repository.split('/')[1]+' checkout run: node scripts/vendor.mjs /absolute/path/to/app-checkout-at-this-head ; then node scripts/check-vendor-drift.mjs /absolute/path/to/app-checkout-at-this-head. Use an isolated CI runner with app dependencies, validate mirror tests on a branch, publish vendor, and update the pinned mirror SHA in .github/workflows/community-contracts.yml before merging the app change.');
 process.exitCode=1;
}
