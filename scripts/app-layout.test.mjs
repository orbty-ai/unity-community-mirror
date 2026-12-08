import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { appLayout } from "./app-layout.mjs";
import { names } from "./identity.mjs";

const mirror = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const write = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
// Minimal app tree: only the three layout markers, at the given roots.
function skeleton(root, { sync, core, product }) {
  for (const d of [].concat(sync)) write(root, `scripts/${d}/upstream-sync/port/generic-rename.mjs`, "export {};\n");
  for (const d of [].concat(core)) write(root, `scripts/${d}/rename-core/INPUTS/inputs.schema.json`, "{}\n");
  for (const d of [].concat(product)) write(root, `src/shared/${d}/branding/product-identity.json`, "{}\n");
}
function withTemp(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-layout-"));
  try {
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("current app: layout equals the paths this mirror's identity used to derive", () =>
  withTemp((root) => {
    const d = names.appSyncDirectory.split("/")[1];
    skeleton(root, { sync: d, core: d, product: d });
    assert.deepEqual(appLayout(root), {
      syncDirectory: names.appSyncDirectory,
      coreSchema: names.appSyncDirectory.replace("upstream-sync/", "rename-core/INPUTS/inputs.schema.json"),
      productIdentity: names.appProductIdentity,
    });
  }));

test("renamed app: core and product identity moved, sync engine kept its directory", () =>
  withTemp((root) => {
    skeleton(root, { sync: "lumen", core: "cedro", product: "cedro" });
    assert.deepEqual(appLayout(root), {
      syncDirectory: "scripts/lumen/upstream-sync/",
      coreSchema: "scripts/cedro/rename-core/INPUTS/inputs.schema.json",
      productIdentity: "src/shared/cedro/branding/product-identity.json",
    });
  }));

test("refuses a checkout with a missing or ambiguous location", () => {
  withTemp((root) => {
    skeleton(root, { sync: "cedro", core: [], product: "cedro" });
    assert.throws(() => appLayout(root), /coreSchema needs exactly one .* found 0/);
  });
  withTemp((root) => {
    skeleton(root, { sync: "cedro", core: "cedro", product: ["cedro", "lumen"] });
    assert.throws(() => appLayout(root), /productIdentity needs exactly one .* found 2: src\/shared\/cedro\/.*, src\/shared\/lumen\//);
  });
  withTemp((root) => {
    skeleton(root, { sync: [], core: "cedro", product: "cedro" });
    write(root, "scripts/cedro/upstream-sync/port/generic-rename.mjs/x", "");
    assert.throws(() => appLayout(root), /syncDirectory needs exactly one/);
  });
  assert.throws(() => appLayout(path.join(os.tmpdir(), "app-layout-absent-" + process.pid)), /found 0/);
});

// End to end: vendor.mjs (and the drift checker, when present) against a renamed fixture app.
// Needs esbuild, taken from an app build root as in vendor-adapter.test.mjs.
test("vendor.mjs vendors a renamed app with zero drift", { skip: !process.env.APP_BUILD_ROOT }, () =>
  withTemp((temp) => {
    const app = path.join(temp, "app");
    const work = path.join(temp, "mirror");
    const sync = "lumen", root = "cedro";
    const vendorSource = fs.readFileSync(path.join(mirror, "scripts/vendor.mjs"), "utf8");
    // Every file vendor.mjs reads, at the renamed layout, with distinct content.
    const port = [...vendorSource.matchAll(/^\s+"([\w.-]+\.(?:mjs|json))",$/gm)].map((m) => m[1]);
    assert.ok(port.includes("generic-rename.mjs") && port.length >= 10, "port list parsed");
    for (const name of port) write(app, `scripts/${sync}/upstream-sync/port/${name}`, `// ${name}\n`);
    write(app, `scripts/${sync}/upstream-sync/rules.json`, "{}\n");
    write(app, `src/shared/${root}/branding/product-identity.json`, JSON.stringify({ name: "Cedro" }) + "\n");
    const contract = JSON.parse(fs.readFileSync(path.join(mirror, "scripts/core-identity-contract.json"), "utf8"));
    write(app, `scripts/${root}/rename-core/INPUTS/inputs.schema.json`, JSON.stringify({ $defs: { identity: { properties: contract } } }));
    const modules = [...vendorSource.matchAll(/^\s+\w+: "(src\/[\w/.-]+\.ts)",$/gm)].map((m) => m[1]);
    assert.equal(modules.length, 8, "contract modules parsed");
    for (const m of modules) write(app, m, `export const source = ${JSON.stringify(m)};\n`);
    const hashModule = modules.find((m) => m.endsWith("plugin-content-hash.ts"));
    write(app, hashModule, `export const format = '${names.treeFormat}';\nexport const state = '${names.destination.stateDirectory}';\n`);
    write(app, "LICENSE", "fixture licence\n");
    write(app, "package.json", JSON.stringify({ name: "fixture", version: "0.0.0-fixture" }));
    fs.symlinkSync(path.join(path.resolve(process.env.APP_BUILD_ROOT), "node_modules"), path.join(app, "node_modules"));
    execFileSync("git", ["init", "-q", app]);
    execFileSync("git", ["-C", app, "add", "-A"]);
    execFileSync("git", ["-C", app, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "fixture"]);
    fs.mkdirSync(work);
    for (const entry of ["scripts", "vendor", "mirror-identity.json", "mirror-identity.schema.json"])
      fs.cpSync(path.join(mirror, entry), path.join(work, entry), { recursive: true });
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const run = (args) => spawnSync(process.execPath, args, { cwd: work, env, encoding: "utf8" });
    fs.rmSync(path.join(work, "vendor/scripts"), { recursive: true });
    fs.rmSync(path.join(work, "vendor/src"), { recursive: true });
    const generated = run(["scripts/vendor.mjs", app]);
    assert.equal(generated.status, 0, generated.stderr + generated.stdout);
    const spec = JSON.parse(fs.readFileSync(path.join(work, "vendor/sources.json"), "utf8"));
    assert.equal(spec.commit, execFileSync("git", ["-C", app, "rev-parse", "HEAD"], { encoding: "utf8" }).trim());
    for (const rel of [
      `scripts/${sync}/upstream-sync/port/generic-rename.mjs`,
      `scripts/${sync}/upstream-sync/rules.json`,
      `src/shared/${root}/branding/product-identity.json`,
      "LICENSE",
      ...modules,
    ]) {
      assert.equal(spec.files[rel], sha(fs.readFileSync(path.join(app, rel))), rel);
      assert.equal(sha(fs.readFileSync(path.join(work, "vendor", rel))), spec.files[rel], rel);
    }
    assert.ok(!Object.keys(spec.files).some((rel) => rel.includes(`/${names.appSyncDirectory.split("/")[1]}/`)), "no path from the mirror's own root");
    const checked = run(["scripts/vendor.mjs", app, "--check"]);
    assert.equal(checked.status, 0, checked.stderr + checked.stdout);
    if (fs.existsSync(path.join(work, "scripts/check-vendor-drift.mjs"))) {
      const drift = run(["scripts/check-vendor-drift.mjs", app]);
      assert.equal(drift.status, 0, drift.stderr);
      assert.deepEqual(JSON.parse(drift.stdout.slice(drift.stdout.lastIndexOf("{\n  \"commit\""))).differences, []);
    }
    // A schema the projection does not accept must stop vendoring, also when called from inside a
    // node --test run (this test's own environment, NODE_TEST_CONTEXT included).
    write(app, `scripts/${root}/rename-core/INPUTS/inputs.schema.json`, JSON.stringify({ $defs: { identity: { properties: {} } } }));
    const nested = (args) => spawnSync(process.execPath, args, { cwd: work, env: process.env, encoding: "utf8" }).status;
    assert.notEqual(nested(["scripts/vendor.mjs", app, "--check"]), 0);
    if (fs.existsSync(path.join(work, "scripts/check-vendor-drift.mjs"))) assert.notEqual(nested(["scripts/check-vendor-drift.mjs", app]), 0);
  }));
