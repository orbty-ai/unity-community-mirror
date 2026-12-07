var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// <stdin>
var stdin_exports = {};
__export(stdin_exports, {
  DEV_FOLDER_SKIPPED_DIRECTORIES: () => DEV_FOLDER_SKIPPED_DIRECTORIES,
  MAX_PLUGIN_FILES: () => MAX_PLUGIN_FILES,
  MAX_PLUGIN_TOTAL_BYTES: () => MAX_PLUGIN_TOTAL_BYTES,
  hashPluginTree: () => hashPluginTree
});
module.exports = __toCommonJS(stdin_exports);
var import_node_crypto = require("node:crypto");
var import_node_fs = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_path = require("node:path");

// ../unity-rename-core-s16c/src/shared/plugins/installation/plugin-path-safety.ts
var WINDOWS_DEVICE_NAME_RE = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9\u00B9\u00B2\u00B3]|lpt[1-9\u00B9\u00B2\u00B3])(?:\..*)?$/i;
var WINDOWS_FORBIDDEN_CHAR_RE = /[<>:"|?*]/;
var PATH_SEGMENT = String.raw`[^<>:"|?*\x00-\x1f\\/]*[^<>:"|?*\x00-\x1f\\/. ]`;
var PLUGIN_RELATIVE_PATH_RE = new RegExp(`^${PATH_SEGMENT}(?:[\\\\/]${PATH_SEGMENT})*$`);
var PLUGIN_REPOSITORY_PATH_RE = new RegExp(`^${PATH_SEGMENT}(?:/${PATH_SEGMENT})*$`);
function pluginPathSegmentError(segment) {
  if (segment.length === 0 || segment === "." || segment === "..") {
    return "empty and dot path segments are not allowed";
  }
  if (segment.endsWith(".") || segment.endsWith(" ")) {
    return "path segments may not end with a dot or space";
  }
  if (WINDOWS_FORBIDDEN_CHAR_RE.test(segment) || [...segment].some((character) => character.charCodeAt(0) <= 31)) {
    return "path segment contains a Windows-forbidden character or alternate-data-stream colon";
  }
  if (WINDOWS_DEVICE_NAME_RE.test(segment)) {
    return "path segment is a Windows reserved device name";
  }
  return null;
}

// <stdin>
var MAX_PLUGIN_FILES = 2e3;
var MAX_PLUGIN_TOTAL_BYTES = 50 * 1024 * 1024;
var DEV_FOLDER_SKIPPED_DIRECTORIES = /* @__PURE__ */ new Set([
  ".git",
  ".orca",
  "node_modules"
]);
async function collectFiles(root, dir, files, counters, skipped) {
  const entries = await (0, import_promises.readdir)(dir, { withFileTypes: true });
  entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  for (const entry of entries) {
    if (dir === root && entry.name === ".git" || skipped.has(entry.name)) {
      continue;
    }
    const segmentError = pluginPathSegmentError(entry.name);
    if (segmentError) {
      return `unsafe plugin path segment "${entry.name}": ${segmentError}`;
    }
    const full = (0, import_node_path.join)(dir, entry.name);
    const stat = await (0, import_promises.lstat)(full);
    counters.entries += 1;
    if (counters.entries > MAX_PLUGIN_FILES) {
      return `plugin exceeds the ${MAX_PLUGIN_FILES}-entry limit`;
    }
    if (stat.isSymbolicLink()) {
      return `symlink not allowed in plugin content: ${(0, import_node_path.relative)(root, full)}`;
    }
    if (stat.isDirectory()) {
      const error = await collectFiles(root, full, files, counters, skipped);
      if (error) {
        return error;
      }
    } else if (stat.isFile()) {
      counters.bytes += stat.size;
      if (counters.bytes > MAX_PLUGIN_TOTAL_BYTES) {
        return `plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit`;
      }
      files.push({ path: full, size: stat.size });
    } else {
      return `unsupported plugin entry type: ${(0, import_node_path.relative)(root, full)}`;
    }
  }
  return null;
}
async function hashFileBounded(hash, file, fileHash) {
  let bytesRead = 0;
  for await (const chunk of (0, import_node_fs.createReadStream)(file.path)) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytesRead += bytes.byteLength;
    if (bytesRead > file.size || bytesRead > MAX_PLUGIN_TOTAL_BYTES) {
      throw new Error(`plugin file changed while hashing: ${file.path}`);
    }
    hash.update(bytes);
    fileHash?.update(bytes);
  }
  if (bytesRead !== file.size) {
    throw new Error(`plugin file changed while hashing: ${file.path}`);
  }
  return bytesRead;
}
async function hashPluginTree(root, options = {}) {
  const files = [];
  try {
    const counters = { entries: 0, bytes: 0 };
    const skipped = options.devFolder ? DEV_FOLDER_SKIPPED_DIRECTORIES : /* @__PURE__ */ new Set();
    const error = await collectFiles(root, root, files, counters, skipped);
    if (error) {
      return { ok: false, error };
    }
    const hash = (0, import_node_crypto.createHash)("sha256");
    hash.update("orca-plugin-tree-v1\0");
    let totalBytes = 0;
    let fileCount = 0;
    for (const file of files) {
      const rel = (0, import_node_path.relative)(root, file.path).replaceAll("\\", "/");
      if (options.only && !options.only.has(rel.toLowerCase())) {
        continue;
      }
      totalBytes += file.size;
      fileCount += 1;
      if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
        return { ok: false, error: `plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit` };
      }
      hashLength(hash, Buffer.byteLength(rel, "utf8"));
      hash.update(rel, "utf8");
      hashLength(hash, file.size);
      const fileHash = options.fileDigests ? (0, import_node_crypto.createHash)("sha256") : null;
      await hashFileBounded(hash, file, fileHash);
      if (fileHash) {
        options.fileDigests?.set(rel, fileHash.digest("hex"));
      }
    }
    return {
      ok: true,
      hash: hash.digest("hex"),
      fileCount,
      totalBytes
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
function hashLength(hash, length) {
  const framedLength = Buffer.allocUnsafe(8);
  framedLength.writeBigUInt64BE(BigInt(length));
  hash.update(framedLength);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEV_FOLDER_SKIPPED_DIRECTORIES,
  MAX_PLUGIN_FILES,
  MAX_PLUGIN_TOTAL_BYTES,
  hashPluginTree
});
