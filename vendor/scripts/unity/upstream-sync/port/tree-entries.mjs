// A tree is either a plain object {path: [mode, kind, oid]} (small callers and tests) or a disk-backed
// view (tree-store.mjs) with get/set/entries, so whole-tree readers never need every path in memory.
export const entryOf = (tree, path) =>
  typeof tree.get === 'function'
    ? tree.get(path)
    : Object.hasOwn(tree, path)
      ? tree[path]
      : undefined
export const entriesOf = (tree) =>
  typeof tree.entries === 'function' ? tree.entries() : Object.entries(tree)
export function setEntry(tree, path, entry) {
  if (typeof tree.set === 'function') {
    tree.set(path, entry)
  } else {
    tree[path] = entry
  }
}
