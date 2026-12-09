import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { names as naming, upstreamHashSource } from "./identity.mjs";
import { appLayout } from "./app-layout.mjs";
import { missingAtCommit } from "./vendor-closure.mjs";
const root = path.resolve(process.argv[2] || naming.appCheckoutDefault);
const out = path.resolve("vendor");
const layout = appLayout(root);
// Run as its own test root: inside another node --test run a nested failure would still exit 0.
const { NODE_TEST_CONTEXT, ...parentEnv } = process.env;
execFileSync(process.execPath, ["--test", "scripts/projection.test.mjs"], {stdio: "inherit", env: {...parentEnv, APP_CORE_SCHEMA: path.join(root, layout.coreSchema)}});
const check = process.argv.includes("--check");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const records = {};
function copy(rel) {
  const b = fs.readFileSync(path.join(root, rel));
  records[rel] = sha(b);
  const dest = path.join(out, rel);
  if (check) {
    if (sha(fs.readFileSync(dest)) !== sha(b)) throw Error("Vendor drift: " + rel);
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, b);
  }
}
const port = layout.syncDirectory + "port/";
for (const name of [
  "generic-rename.mjs",
  "generic-rename.json",
  "generic-rename-lexer.mjs",
  "generic-rename-tree.mjs",
  "generic-rename-path-plan.mjs",
  "generic-rename-identities.mjs",
  "generic-rename-scan.mjs",
  "tree-store.mjs",
  "git-process.mjs",
  "tree-entries.mjs",
  "merge-limits.json",
  "generated-artifacts.mjs",
  "generated-artifacts.json",
  "bundled-plugin-hashes.mjs",
  "bundled-skill-hashes.mjs",
  "lockfile-content-hashes.mjs",
])
  copy(port + name);
copy(layout.syncDirectory + "rules.json");
copy(layout.productIdentity);
copy("LICENSE");
const require = createRequire(path.join(root, "package.json"));
const esbuild = require("esbuild");
const modules = {
  marketplace: "src/shared/plugins/catalog/plugin-marketplace.ts",
  kill: "src/shared/plugins/catalog/plugin-kill-list.ts",
  catalog: "src/shared/plugins/catalog/plugin-catalog.ts",
  manifest: "src/shared/plugins/manifest/plugin-manifest.ts",
  release: "src/shared/plugins/catalog/plugin-catalog-release.ts",
  provenance: "src/main/plugins/catalog/plugin-marketplace-provenance.ts",
  hash: "src/main/plugins/artifacts/plugin-content-hash.ts",
  installer: "src/main/plugins/installation/plugin-install-staging.ts",
};
const result = esbuild.buildSync({
  absWorkingDir: root,
  stdin: {
    contents: Object.entries(modules)
      .map(([n, p]) => `export * as ${n} from './${p}'`)
      .join("\n"),
    resolveDir: root,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
  metafile: true,
  logLevel: "error",
  // Workspace packages by their tracked sources, never their untracked build output.
  conditions: [naming.sourceCondition],
});
for (const file of Object.keys(result.metafile.inputs)) {
  const abs = path.resolve(root, file);
  if (abs.startsWith(root + "/") && !file.includes("node_modules") && file != "<stdin>")
    records[path.relative(root, abs)] = sha(fs.readFileSync(abs));
}
// Every recorded first-party source must be a file of the app commit sources.json names: a build
// output or any other file outside that commit would make the closure unverifiable against it, so
// the vendor refuses it (it never filters the closure).
const commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const missing = missingAtCommit(root, commit, Object.keys(records));
if (missing.length) throw Error("Vendor closure has files the app commit " + commit + " does not hold: " + missing.join(", "));
const bundle = result.outputFiles[0].contents;
// Keep every recorded first-party source reviewable, not only the rename modules.
for (const rel of Object.keys(records)) copy(rel);
if (check) {
  if (sha(fs.readFileSync(path.join(out, "contracts.cjs"))) !== sha(bundle))
    throw Error("Contract bundle drift");
} else fs.writeFileSync(path.join(out, "contracts.cjs"), bundle);
const hashSource = upstreamHashSource(fs.readFileSync(path.join(root, modules.hash), "utf8"), naming);
const upstreamHash = esbuild.buildSync({
  absWorkingDir: root,
  stdin: {
    contents: hashSource,
    resolveDir: path.join(root, path.dirname(modules.hash)),
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
  logLevel: "error",
  // Workspace packages by their tracked sources, never their untracked build output.
  conditions: [naming.sourceCondition],
}).outputFiles[0].contents;
if (check) {
  if (sha(fs.readFileSync(path.join(out, "upstream-hash.cjs"))) !== sha(upstreamHash))
    throw Error("Upstream hash adapter drift");
} else fs.writeFileSync(path.join(out, "upstream-hash.cjs"), upstreamHash);
if (!check)
  fs.writeFileSync(
    path.join(out, "sources.json"),
    JSON.stringify(
      {
        repository: naming.appRepository,
        commit,
        hostVersion: JSON.parse(fs.readFileSync(path.join(root, "package.json"))).version,
        files: records,
        bundleHash: sha(bundle),
        upstreamHash: sha(upstreamHash),
      },
      null,
      2,
    ) + "\n",
  );
console.log(
  check ? "Vendor matches product source" : "Generated product contracts and rename implementation",
);
