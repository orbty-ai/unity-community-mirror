import fs from "node:fs";
import path from "node:path";

// Where the app keeps the sync engine, the rename core's input schema and the product identity.
// Read from the app checkout itself, never from this mirror's identity: after a rename the core and
// the product identity move to the new root while the sync engine directory may keep its name, so
// no single root derived here could name all three. Each must resolve to exactly one directory.
const MARKERS = Object.freeze({
  syncDirectory: { parent: "scripts", marker: "upstream-sync/port/generic-rename.mjs", at: (d) => `scripts/${d}/upstream-sync/` },
  coreSchema: { parent: "scripts", marker: "rename-core/INPUTS/inputs.schema.json", at: (d) => `scripts/${d}/rename-core/INPUTS/inputs.schema.json` },
  productIdentity: { parent: "src/shared", marker: "branding/product-identity.json", at: (d) => `src/shared/${d}/branding/product-identity.json` },
});

function locate(root, key, { parent, marker, at }) {
  let entries = [];
  try {
    entries = fs.readdirSync(path.join(root, parent), { withFileTypes: true });
  } catch {}
  const found = entries
    .filter((e) => e.isDirectory() && fs.statSync(path.join(root, parent, e.name, marker), { throwIfNoEntry: false })?.isFile())
    .map((e) => at(e.name))
    .sort();
  if (found.length !== 1)
    throw Error(`App layout: ${key} needs exactly one ${parent}/*/${marker} in ${root}, found ${found.length}${found.length ? ": " + found.join(", ") : ""}`);
  return found[0];
}

export function appLayout(root) {
  return Object.freeze(Object.fromEntries(Object.entries(MARKERS).map(([key, spec]) => [key, locate(root, key, spec)])));
}
