import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { missingAtCommit } from "./vendor-closure.mjs";
import { names } from "./identity.mjs";

const git = (root, ...args) =>
  execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@invalid", ...args], { encoding: "utf8" });

test("closure membership is the recorded commit's tree, not the index or the working tree", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-closure-"));
  try {
    git(root, "init", "-q");
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/kept.ts"), "export const kept = 1;\n");
    fs.writeFileSync(path.join(root, "src/removed.ts"), "export const removed = 1;\n");
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "base");
    const commit = git(root, "rev-parse", "HEAD").trim();
    // Staged only: in the index, not in the commit.
    fs.writeFileSync(path.join(root, "src/staged.js"), "built\n");
    git(root, "add", "src/staged.js");
    // Staged deletion with the file still on disk: in the commit, not in the index.
    git(root, "rm", "-q", "--cached", "src/removed.ts");
    // Untracked build output.
    fs.mkdirSync(path.join(root, "dist"));
    fs.writeFileSync(path.join(root, "dist/out.js"), "built\n");
    assert.deepEqual(
      missingAtCommit(root, commit, ["src/kept.ts", "src/removed.ts", "src/staged.js", "dist/out.js"]),
      ["dist/out.js", "src/staged.js"],
    );
    assert.deepEqual(missingAtCommit(root, commit, ["src/kept.ts", "src/removed.ts"]), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("both vendor builds resolve with the identity's source condition", () => {
  const source = fs.readFileSync(new URL("./vendor.mjs", import.meta.url), "utf8");
  assert.equal(source.match(/conditions: \[naming\.sourceCondition\]/g)?.length, 2);
  assert.equal(source.match(/esbuild\.buildSync\(/g)?.length, 2);
  assert.match(source, /missingAtCommit\(root, commit, Object\.keys\(records\)\)/);
  assert.match(source, /^\s+commit,$/m);
});

test("a workspace package resolves to its tracked source under the condition, to dist without it", { skip: !process.env.APP_BUILD_ROOT }, () => {
  const esbuild = createRequire(path.resolve(process.env.APP_BUILD_ROOT, "package.json"))("esbuild");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vendor-condition-"));
  try {
    const pkg = path.join(root, "packages/host");
    fs.mkdirSync(path.join(pkg, "src"), { recursive: true });
    fs.mkdirSync(path.join(pkg, "dist"), { recursive: true });
    fs.writeFileSync(path.join(pkg, "src/run.ts"), "export const run = 'source';\n");
    fs.writeFileSync(path.join(pkg, "dist/run.js"), "exports.run = 'built';\n");
    fs.writeFileSync(
      path.join(pkg, "package.json"),
      JSON.stringify({ name: "@fixture/host", exports: { ".": { [names.sourceCondition]: "./src/run.ts", default: "./dist/run.js" } } }),
    );
    fs.mkdirSync(path.join(root, "node_modules/@fixture"), { recursive: true });
    fs.symlinkSync(pkg, path.join(root, "node_modules/@fixture/host"), "dir");
    const inputs = (conditions) =>
      Object.keys(
        esbuild.buildSync({
          absWorkingDir: root,
          stdin: { contents: "export { run } from '@fixture/host'", resolveDir: root, loader: "ts" },
          bundle: true, platform: "node", format: "cjs", write: false, metafile: true, logLevel: "error",
          ...(conditions ? { conditions } : {}),
        }).metafile.inputs,
      ).filter((file) => file !== "<stdin>");
    assert.deepEqual(inputs([names.sourceCondition]), ["packages/host/src/run.ts"]);
    assert.deepEqual(inputs(null), ["packages/host/dist/run.js"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
