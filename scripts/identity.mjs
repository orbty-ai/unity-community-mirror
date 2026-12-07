// Every product-specific name the mirror scripts use is derived here from mirror-identity.json.
// The document follows the rename core's inputs contract (schemaVersion 3, executionMode SYNC):
// originIdentities are the identities the mirror converts from (the first is the primary origin),
// destinationIdentity is the product it converts to, and bindings hold the repositories and
// attributions the identities alone cannot give. This module names no product.
import fs from "node:fs";

const PATTERNS = {
  id: /^[A-Z][A-Z0-9_]*$/,
  visibleName: /^[A-Z][a-z]+$/,
  identifierRoot: /^[a-z][a-z0-9]*$/,
  internalName: /^[a-z][a-z0-9-]*$/,
};
const ROLES = new Set(["CURRENT_PRODUCT", "UPSTREAM", "HISTORICAL", "DESTINATION"]);
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const OWNER = /^[A-Za-z0-9-]+$/;
const STATE_DIRECTORY = /^\.[a-z][a-z0-9-]*$/;

function identity(value, where, product = true) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(where + ": identity object required");
  for (const [key, pattern] of Object.entries(PATTERNS))
    if (typeof value[key] !== "string" || !pattern.test(value[key])) throw Error(`${where}.${key} is missing or malformed`);
  if (!ROLES.has(value.role)) throw Error(where + ".role is not a role of the inputs contract");
  if (!Array.isArray(value.domainIds) || value.domainIds.some((id) => !PATTERNS.id.test(id)))
    throw Error(where + ".domainIds must list domain ids");
  if (!Array.isArray(value.forms) || !value.forms.length) throw Error(where + ".forms must list at least one form");
  // As in the inputs contract, the identities the names are taken from carry their productIdentity.
  const document = value.productIdentity;
  if (!product && document === undefined) return value;
  if (!document || typeof document.name !== "string" || document.name !== value.visibleName)
    throw Error(where + ".productIdentity.name must equal visibleName");
  if (typeof document.stateDirectory !== "string" || !STATE_DIRECTORY.test(document.stateDirectory))
    throw Error(where + ".productIdentity.stateDirectory is missing or malformed");
  return value;
}

function binding(bindings, key, pattern) {
  const value = bindings[key];
  if (typeof value !== "string" || !value || (pattern && !pattern.test(value)))
    throw Error("bindings." + key + " is missing or malformed");
  return value;
}

// Derive the names; throws on a malformed document or two identities sharing a name.
export function mirrorNames(document) {
  if (document?.schemaVersion !== 3 || document.executionMode !== "SYNC")
    throw Error("mirror identity: schemaVersion 3 and executionMode SYNC required");
  if (!Array.isArray(document.originIdentities) || !document.originIdentities.length)
    throw Error("mirror identity: at least one origin identity required");
  const origins = document.originIdentities.map((value, i) => identity(value, `originIdentities[${i}]`, i === 0));
  const destination = identity(document.destinationIdentity, "destinationIdentity");
  if (destination.role !== "DESTINATION" || origins.some(i => i.role === "DESTINATION") || !origins.some(i => i.role === "UPSTREAM"))
    throw Error("mirror identity: SYNC requires UPSTREAM origins and a DESTINATION destination");
  for (const key of ["id", "visibleName", "identifierRoot", "internalName"]) {
    const seen = new Set();
    for (const value of [...origins, destination]) {
      const name = value[key].toLowerCase();
      if (seen.has(name)) throw Error(`mirror identity: two identities share ${key} ${value[key]}`);
      seen.add(name);
    }
  }
  const bindings = document.bindings ?? {};
  const owner = binding(bindings, "owner", OWNER);
  const origin = origins[0];
  const o = origin.identifierRoot,
    d = destination.identifierRoot,
    D = d.toUpperCase();
  const words = (list) => list.map((value) => value.identifierRoot).join("|");
  return Object.freeze({
    origin: Object.freeze({
      visibleName: origin.visibleName,
      root: o,
      internalName: origin.internalName,
      stateDirectory: origin.productIdentity.stateDirectory,
    }),
    destination: Object.freeze({
      visibleName: destination.visibleName,
      root: d,
      upper: D,
      internalName: destination.internalName,
      stateDirectory: destination.productIdentity.stateDirectory,
    }),
    originRoots: Object.freeze(origins.map((value) => value.identifierRoot)),
    // A whole origin word (case-insensitive) left in text an origin identity produced.
    originWord: new RegExp(`(?:^|[^a-z])(?:${words(origins)})(?=[^a-z]|$)`, "i"),
    originSubstring: new RegExp(words(origins), "i"),
    owner,
    repository: bindings.repository === undefined ? null : binding(bindings, "repository", REPOSITORY),
    upstreamRepository:
      bindings.upstreamRepository === undefined ? null : binding(bindings, "upstreamRepository", REPOSITORY),
    appRepository: binding(bindings, "appRepository", REPOSITORY),
    bindings: Object.freeze({ ...bindings }),
    pluginIdPrefix: `${owner}.${d}-`,
    manifest: `${d}-plugin.json`,
    originManifest: `${o}-plugin.json`,
    catalog: `${d}-catalog.json`,
    originCatalog: `${o}-catalog.json`,
    marketplace: `${d}-marketplace.json`,
    treeFormat: `${d}-plugin-tree-v1`,
    originTreeFormat: `${o}-plugin-tree-v1`,
    versionLabel: d,
    revisionPolicy: `next-patch-${d}`,
    modificationsNotice: `${D}_MODIFICATIONS_NOTICE.txt`,
    additionalLicenses: `${D}_ADDITIONAL_LICENSES.txt`,
    bundleMeta: `.${d}-bundle-meta.json`,
    temp: (purpose) => `${d}-${purpose}-`,
    // App tree layout (paths of the product the contracts are vendored from).
    appSyncDirectory: `scripts/${d}/upstream-sync/`,
    appProductIdentity: `src/shared/${d}/branding/product-identity.json`,
    appCheckoutDefault: `../${d}-plugin-sync`,
    vendorRename: `vendor/scripts/${d}/upstream-sync/port/generic-rename.mjs`,
  });
}

export function loadMirrorNames(file = new URL("../mirror-identity.json", import.meta.url)) {
  return mirrorNames(JSON.parse(fs.readFileSync(file, "utf8")));
}

// The upstream verifier is the product's own hash module with the destination tree-format tag and
// state directory turned back into the origin's. Refuses a source that does not carry them, so a
// changed product never yields a verifier that silently hashes like the destination.
export function upstreamHashSource(source, names) {
  const pairs = [
    [names.treeFormat, names.originTreeFormat],
    [`'${names.destination.stateDirectory}'`, `'${names.origin.stateDirectory}'`],
  ];
  let out = source;
  for (const [from, to] of pairs) {
    if (!out.includes(from)) throw Error("Hash source does not carry " + from);
    out = out.replaceAll(from, to);
  }
  return out;
}

export const names = loadMirrorNames();
