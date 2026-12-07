import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { entriesOf, entryOf } from './tree-entries.mjs'

// The packaged plugin verifier, relative to the checkout root. Its hash domain belongs to the product,
// so a rename hashes with the renamed verifier (passed as `verifier`); the sync uses the checkout's.
export const PLUGIN_VERIFIER_PATH =
  'config/scripts/desktop-distribution/runtime-verification/verify-packaged-plugin-resources.cjs'

export function refreshBundledPluginHashes(
  tree,
  read,
  verifier = createRequire(import.meta.url)(`../../../../${PLUGIN_VERIFIER_PATH}`)
) {
  const indexPath = 'resources/plugins/launch/bundled-plugins.json'
  if (!entryOf(tree, indexPath)) {
    return null
  }
  const original = read(entryOf(tree, indexPath)[2])
  const index = JSON.parse(original)
  if (index.version !== 1 || !Array.isArray(index.plugins)) {
    throw new Error('generic-rename: invalid bundled plugin index')
  }
  const directory = mkdtempSync(join(tmpdir(), 'unity-plugin-hashes-'))
  try {
    for (const entry of index.plugins) {
      if (
        typeof entry.path !== 'string' ||
        !/^[A-Za-z0-9._-]+$/.test(entry.path) ||
        ['.', '..'].includes(entry.path)
      ) {
        throw new Error('generic-rename: unsafe bundled plugin path')
      }
      const prefix = `resources/plugins/launch/${entry.path}/`
      const root = join(directory, entry.path)
      mkdirSync(root)
      let count = 0
      for (const [path, [mode, kind, oid]] of entriesOf(tree)) {
        if (!path.startsWith(prefix)) {
          continue
        }
        const relative = path.slice(prefix.length)
        if (
          kind !== 'blob' ||
          !['100644', '100755'].includes(mode) ||
          relative.split('/').some((part) => !part || part === '.' || part === '..') ||
          /[\\:\0]/.test(relative)
        ) {
          throw new Error(`generic-rename: unsafe bundled plugin entry ${path}`)
        }
        const target = join(root, relative)
        // Refuse before the verifier enumerates a directory beyond its existing 2,000-entry limit.
        if (count >= 2000) {
          throw new Error('plugin exceeds the 2000-entry limit')
        }
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, read(oid))
        count++
      }
      if (!count) {
        throw new Error(`generic-rename: missing bundled plugin ${entry.path}`)
      }
      entry.contentHash = verifier.hashPackagedPluginTree(root)
    }
    const updated = Buffer.from(`${JSON.stringify(index, null, 2)}\n`)
    return updated.equals(original) ? null : { path: indexPath, bytes: updated }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
