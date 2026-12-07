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

// Discovery only proposes (SY_05): a lockfile beside the manifest its generator reads gets a
// reviewable declaration, narrow to that one root, to copy into generated-artifacts.json. Nothing
// is declared automatically, no glob is authorized, and a lockfile with no manifest beside it (or a
// marked file with no known generator) gets no proposal: it stays an unknown file that blocks.
const LOCK_GENERATORS = [
  {
    lock: 'Cargo.lock',
    manifest: 'Cargo.toml',
    kind: 'cargo',
    declare: (dir, at) => ({
      inputs: [at('Cargo.toml'), at('**/Cargo.toml'), at('.cargo/**')],
      cargoRoot: dir
    })
  },
  {
    lock: 'pnpm-lock.yaml',
    manifest: 'package.json',
    kind: 'pnpm',
    declare: (dir, at) => ({
      inputs: [
        at('**/package.json'),
        at('package.json'),
        at('pnpm-workspace.yaml'),
        at('patches/**')
      ],
      pnpmRoot: dir
    })
  }
]

export function proposeGeneratedDeclaration(path, has) {
  const dir = posix.dirname(path)
  const name = posix.basename(path)
  const generator = LOCK_GENERATORS.find((g) => g.lock === name)
  if (!generator) {
    return { path, reason: 'no known generator: declare its command and inputs after review' }
  }
  const at = (rest) => (dir === '.' ? rest : `${dir}/${rest}`)
  if (!has(at(generator.manifest))) {
    return { path, reason: `no ${generator.manifest} beside it: not a ${generator.kind} lockfile` }
  }
  const id = `${generator.kind}-${dir === '.' ? 'root' : dir.replaceAll('/', '-')}`
  if (generatedArtifacts.artifacts.some((artifact) => artifact.id === id)) {
    return { path, reason: `declaration id ${id} is already taken: review by hand` }
  }
  return { path, proposal: { id, outputs: [path], ...generator.declare(dir, at) } }
}

export function assertGeneratedDeclarations(tree, read) {
  const undeclared = undeclaredGeneratedFiles(
    Object.entries(tree)
      .filter(([path, [, kind]]) => kind === 'blob' && isGeneratedCandidate(path))
      .map(([path, [, , oid]]) => ({ path, text: read(oid).subarray(0, 600).toString('utf8') }))
  )
  if (undeclared.length) {
    const has = (path) => tree[path]?.[1] === 'blob'
    const review = undeclared.map((path) => proposeGeneratedDeclaration(path, has))
    throw new Error(
      `generic-rename: generated outputs need declarations: ${undeclared.join(', ')}; review and declare them in generated-artifacts.json (discovery never declares): ${JSON.stringify(review)}`
    )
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
