import { createRequire } from 'node:module'
import { posix } from 'node:path'
import { entriesOf, entryOf } from './tree-entries.mjs'

export function refreshLockfileContentHashes(tree, read) {
  const outputs = []
  const locks = []
  for (const [path] of entriesOf(tree)) {
    if (/(^|\/)pnpm-lock\.yaml$/.test(path)) {
      locks.push(path)
    }
  }
  if (!locks.length) {
    return outputs
  }
  const require = createRequire(import.meta.url)
  const contentModule =
    require.resolve('../../../../config/scripts/skills/bundle-generation/skill-manifest-content.mjs')
  const { parseAllDocuments, parse } = createRequire(contentModule)('yaml')
  const { sha256 } = require(contentModule)
  for (const path of locks) {
    const root = posix.dirname(path)
    const policyPath = posix.join(root, 'pnpm-workspace.yaml')
    if (!entryOf(tree, policyPath)) {
      continue
    }
    const policy = parse(read(entryOf(tree, policyPath)[2]).toString()) ?? {}
    const original = read(entryOf(tree, path)[2]).toString()
    const documents = parseAllDocuments(original)
    if (documents.some((document) => document.errors.length)) {
      throw new Error(`generic-rename: invalid lockfile ${path}`)
    }
    const replacements = new Map()
    for (const document of documents) {
      const lock = document.toJS()
      for (const [specifier, patch] of Object.entries(policy.patchedDependencies ?? {})) {
        const old = lock?.patchedDependencies?.[specifier]
        if (typeof old !== 'string' || !/^[a-f0-9]{64}$/.test(old)) {
          continue
        }
        const source = posix.normalize(posix.join(root, patch))
        if (!entryOf(tree, source) || entryOf(tree, source)[0] !== '100644') {
          throw new Error(`generic-rename: missing patch ${source}`)
        }
        const digest = sha256(read(entryOf(tree, source)[2]))
        if (replacements.has(old) && replacements.get(old) !== digest) {
          throw new Error(`generic-rename: ambiguous patch digest ${path}`)
        }
        replacements.set(old, digest)
      }
      if (policy.pnpmfile && typeof lock?.pnpmfileChecksum === 'string') {
        const source = posix.normalize(posix.join(root, policy.pnpmfile))
        if (!entryOf(tree, source) || !['100644', '100755'].includes(entryOf(tree, source)[0])) {
          throw new Error(`generic-rename: missing pnpmfile ${source}`)
        }
        replacements.set(
          lock.pnpmfileChecksum,
          `sha256-${Buffer.from(sha256(read(entryOf(tree, source)[2])), 'hex').toString('base64')}`
        )
      }
    }
    const updated = original.replace(
      /sha256-[A-Za-z0-9+/=]+|[a-f0-9]{64}/g,
      (value) => replacements.get(value) ?? value
    )
    if (updated !== original) {
      outputs.push({ path, bytes: Buffer.from(updated) })
    }
  }
  return outputs
}
