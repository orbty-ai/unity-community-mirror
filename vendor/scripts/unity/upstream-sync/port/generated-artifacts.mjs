import { readFileSync } from 'node:fs'
import { posix } from 'node:path'

export const generatedArtifacts = JSON.parse(
  readFileSync(new URL('./generated-artifacts.json', import.meta.url), 'utf8')
)
export const generatedOutputPaths = new Set(
  generatedArtifacts.artifacts.flatMap((artifact) => artifact.outputs)
)

export function generatedArtifactInputs(artifact, path) {
  return (
    !artifact.outputs.includes(path) &&
    (artifact.inputs.some((pattern) => posix.matchesGlob(path, pattern)) ||
      path === artifact.command?.[0])
  )
}

export function undeclaredGeneratedFiles(files) {
  const classified = new Set([
    ...generatedOutputPaths,
    ...generatedArtifacts.exclusions.map((entry) => entry.path)
  ])
  return files
    .filter(
      ({ path, text }) =>
        !classified.has(path) &&
        (/\.generated\.(?:[cm]?[jt]sx?|json|ya?ml|toml|lock|md|txt)$/.test(path) ||
          /(?:^|\/)(?:pnpm-lock\.yaml|Cargo\.lock|Gemfile\.lock)$/.test(path) ||
          /^\s*(?:\/\/|#|<!--)\s*(?:this file is )?(?:automatically |auto[- ]?)?@?generated(?:\s+(?:by|from)\b|;)/im.test(
            text
          ))
    )
    .map(({ path }) => path)
}

export function assertGeneratedDeclarations(tree, read) {
  const undeclared = undeclaredGeneratedFiles(
    Object.entries(tree)
      .filter(([path, [, kind]]) => kind === 'blob' && isGeneratedCandidate(path))
      .map(([path, [, , oid]]) => ({ path, text: read(oid).subarray(0, 600).toString('utf8') }))
  )
  if (undeclared.length) {
    throw new Error(`generic-rename: generated outputs need declarations: ${undeclared.join(', ')}`)
  }
}

export function generatedObjectIds(trees) {
  return Object.values(trees).flatMap((tree) =>
    [...tree]
      .filter(([path, [, kind]]) => kind === 'blob' && isGeneratedCandidate(path))
      .map(([, [, , oid]]) => oid)
  )
}

export const isGeneratedCandidate = (path) =>
  /\.(?:[cm]?[jt]sx?|json|ya?ml|toml|lock|md|txt)$/.test(path)
