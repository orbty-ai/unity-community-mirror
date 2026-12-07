import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createRequire} from "node:module";
test("adapter bytes are independent of checkout location", {skip: !process.env.APP_BUILD_ROOT}, () => {
 const esbuild=createRequire(path.resolve(process.env.APP_BUILD_ROOT, "package.json"))("esbuild");
 const temp=fs.mkdtempSync(path.join(os.tmpdir(), "adapter-proof-"));
 try {
 const outputs=["first", "nested/second"].map(name=>{
 const root=path.join(temp,name); fs.mkdirSync(path.join(root,"src"),{recursive:true});
 fs.writeFileSync(path.join(root,"src/dependency.ts"), "export const value = 42;");
 const source=fs.readFileSync(new URL("./vendor.mjs",import.meta.url),"utf8");
 assert.match(source,/const upstreamHash = esbuild.buildSync\(\{\s*absWorkingDir: root,/);
 return esbuild.buildSync({absWorkingDir:root,stdin:{contents:"export {value} from \"./dependency\"",resolveDir:path.join(root,"src"),loader:"ts"},bundle:true,platform:"node",format:"cjs",write:false}).outputFiles[0].contents;
 });
 assert.deepEqual(outputs[0], outputs[1]);
 assert.ok(Buffer.from(outputs[0]).toString().includes("// src/dependency.ts"));
 } finally {fs.rmSync(temp,{recursive:true,force:true});}
});
