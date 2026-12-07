import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {mirrorNames} from "./identity.mjs";
const read = p => JSON.parse(fs.readFileSync(p, "utf8"));
const schema = read(new URL("../mirror-identity.schema.json", import.meta.url));
const frozen = read(new URL("./core-identity-contract.json", import.meta.url));
test("projection shares core field names, roles and grammar", () => {
 const core = process.env.APP_CORE_SCHEMA ? read(process.env.APP_CORE_SCHEMA).$defs.identity.properties : frozen;
 for (const [key, value] of Object.entries(frozen)) {
  assert.deepEqual(schema.properties.destinationIdentity.properties[key], core[key], key);
  assert.deepEqual(schema.properties.originIdentities.items.properties[key], core[key], key);
 }
});
test("projection rejects extra fields at every boundary", () => {
 for (const select of [d=>d, d=>d.bindings, d=>d.destinationIdentity, d=>d.destinationIdentity.productIdentity]) {
  const d=read(new URL("../mirror-identity.json", import.meta.url)); select(d).unexpected=true;
  assert.throws(()=>mirrorNames(d), /not accepted/);
 }
});
test("adapter generator sets stable app working directory", () => {
 const source=fs.readFileSync(new URL("./vendor.mjs", import.meta.url), "utf8");
 assert.match(source, /const upstreamHash = esbuild.buildSync\(\{\s*absWorkingDir: root,/);
 const adapter=fs.readFileSync(new URL("../vendor/upstream-hash.cjs", import.meta.url), "utf8");
 assert.ok(!/^\/\/ (?:\.\.\/|\/)/m.test(adapter));
});
