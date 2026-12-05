// Git tree operations of the generic rename (see generic-rename.mjs): normalize, apply, inventory,
// residual scan and the fail-closed gate for external-shaped names.
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { segments, textOf } from './generic-rename-lexer.mjs'
import { refreshBundledPluginHashes } from './bundled-plugin-hashes.mjs'
import { refreshBundledSkillHashes } from './bundled-skill-hashes.mjs'
import { refreshLockfileContentHashes } from './lockfile-content-hashes.mjs'
import { assertGeneratedDeclarations, generatedObjectIds } from './generated-artifacts.mjs'

const GIT = process.env.UNITY_SYNC_GIT ?? 'git'
function git(repo, args, input) {
  const r = spawnSync(GIT, ['-C', repo, ...args], { input, maxBuffer: 2 ** 31 })
  if (r.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${r.stderr.toString()}`)
  }
  return r.stdout
}
function lsTree(repo, commit) {
  const entries = new Map()
  for (const record of git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit])
    .toString('utf8')
    .split('\0')) {
    if (!record) {
      continue
    }
    const tab = record.indexOf('\t')
    const [mode, kind, oid] = record.slice(0, tab).split(' ')
    entries.set(record.slice(tab + 1), [mode, kind, oid])
  }
  return entries
}
function grepCandidates(repo, commit) {
  const r = spawnSync(
    GIT,
    ['-C', repo, 'grep', '-l', '-z', '-i', '-a', '-F', '-e', 'orca', commit],
    {
      maxBuffer: 2 ** 31
    }
  )
  if (r.status === 1) {
    return new Set()
  }
  if (r.status !== 0) {
    throw new Error(`git grep failed: ${r.stderr.toString()}`)
  }
  const prefix = `${commit}:`
  return new Set(
    r.stdout
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((p) => (p.startsWith(prefix) ? p.slice(prefix.length) : p))
  )
}
function readBlobs(repo, oids) {
  const out = new Map()
  if (!oids.length) {
    return out
  }
  const raw = git(repo, ['cat-file', '--batch'], `${oids.join('\n')}\n`)
  let at = 0
  for (const oid of oids) {
    const eol = raw.indexOf(10, at)
    const [, kind, size] = raw.subarray(at, eol).toString().split(' ')
    if (kind !== 'blob') {
      throw new Error(`generic-rename: ${oid} is not a blob`)
    }
    const start = eol + 1
    out.set(oid, raw.subarray(start, start + Number(size)))
    at = start + Number(size) + 1
  }
  return out
}
function writeBlobs(repo, contents, write = true) {
  if (!contents.length) {
    return []
  }
  const dir = mkdtempSync(join(tmpdir(), 'unity-generic-rename-'))
  try {
    const files = contents.map((bytes, i) => {
      const file = join(dir, String(i))
      writeFileSync(file, bytes)
      return file
    })
    return git(
      repo,
      ['hash-object', ...(write ? ['-w'] : []), '--no-filters', '--stdin-paths'],
      `${files.join('\n')}\n`
    )
      .toString()
      .trim()
      .split('\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const SAFE = (p) =>
  p.length > 0 &&
  !p.startsWith('/') &&
  !p.includes('\\') &&
  !p.includes('\0') &&
  p.split('/').every((s) => s && s !== '.' && s !== '..')
const fold = (p) => p.normalize('NFC').toLowerCase()

// External-shaped names carrying the token: a URL host, a GitHub owner/repo, a dependency or a bare module
// specifier. Each must be in the reviewed inventory (generic-rename.json externalReviewed) with its
// decision; a new one fails closed instead of being renamed silently (an upstream dependency, a third-party
// host or protocol endpoint must byte-match the real external system).
const TOKEN = /(?<![A-Za-z])orca|(?<![A-Z])Orca|(?<![A-Z])ORCA/
const HOST_RE = /\bhttps?:\/\/([A-Za-z0-9.-]+)/g
const GITHUB_RE = /\bgithub\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g
const SPECIFIER_RE =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"./][^'"]*)['"]/gm
const packageName = (specifier) =>
  specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
export function externalCandidates(mapper, path, text, workspaceNames) {
  const reviewed = mapper.spec.externalReviewed
  const found = []
  const seen = (kind, value) => {
    if (!Object.hasOwn(reviewed[kind] ?? {}, value)) {
      found.push({ kind, value, path })
    }
  }
  const covered = (value) => mapper.residuals(value).found.length === 0
  for (const m of text.matchAll(HOST_RE)) {
    const host = m[1].replace(/\.$/, '')
    if (TOKEN.test(host) && !/(?:^|\.)(?:on)?orca\.dev$/i.test(host)) {
      seen('hosts', host)
    }
  }
  for (const m of text.matchAll(GITHUB_RE)) {
    const repo = `${m[1]}/${m[2].replace(/\.git$/, '')}`
    if (
      TOKEN.test(repo) &&
      m[1] !== 'apps' &&
      !covered(m[0]) &&
      // GitHub owners are case-insensitive (StablyAI/Orca is the upstream repository).
      m[1].toLowerCase() !== mapper.spec.upstreamIdentity.sourceRepo.split('/')[0].toLowerCase()
    ) {
      seen('githubRepos', repo)
    }
  }
  const packages = new Set()
  if (/(^|\/)package\.json$/.test(path)) {
    try {
      const manifest = JSON.parse(text)
      for (const field of [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies'
      ]) {
        Object.keys(manifest[field] ?? {}).forEach((name) => packages.add(name))
      }
    } catch {
      // not JSON: no dependency names
    }
  } else if (/\.[cm]?[jt]sx?$/.test(path)) {
    for (const m of text.matchAll(SPECIFIER_RE)) {
      packages.add(packageName(m[1]))
    }
  }
  for (const name of packages) {
    if (TOKEN.test(name) && !workspaceNames.has(name)) {
      seen('packages', name)
    }
  }
  return found
}

// B06: every URL the mapping changes must be this product's (its service domain, a reviewed owned or
// to-create name) or reserved sample data; an invented third-party name refuses the sync.
const URL_RE = /\b(?:https?|git|ssh):\/\/[^\s'"`)<>\]]+|\bgit@github\.com:[^\s'"`)<>\]]+/g
const RESERVED_HOST =
  /^(?:localhost|127\.0\.0\.1|\[::1\]|(?:[a-z0-9-]+\.)*(?:example|test|invalid|localhost)|(?:[a-z0-9-]+\.)*example\.(?:com|net|org))$/i
function urlKey(url) {
  try {
    const parsed = new URL(url.replace(/^git@github\.com:/, 'ssh://git@github.com/'))
    return `${parsed.hostname}${parsed.pathname}`.replace(/\.$/, '').toLowerCase()
  } catch {
    return null
  }
}
export function producedNames(mapper, path, before, after) {
  const seen = new Set(before.match(URL_RE) ?? [])
  const reviewed = Object.keys(mapper.spec.producedReviewed?.prefixes ?? {}).map((k) =>
    k.toLowerCase()
  )
  const found = []
  for (const url of after.match(URL_RE) ?? []) {
    const key = urlKey(url)
    if (seen.has(url) || !key) {
      continue
    }
    const host = key
      .split('/')[0]
      .replace(/[^a-z0-9.:[\]-].*$/, '')
      .replace(/\.$/, '')
    if (
      host === mapper.identity.serviceDomain ||
      host.endsWith(`.${mapper.identity.serviceDomain}`) ||
      RESERVED_HOST.test(host) ||
      reviewed.some(
        (prefix) =>
          key === prefix ||
          key.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`) ||
          key.startsWith(`${prefix}.`)
      )
    ) {
      continue
    }
    found.push({ kind: 'produced-name', value: key, path })
  }
  // Repository slugs produced outside URLs (Homebrew taps, CI repository references).
  const owner = mapper.identity.updateFeed.repo.split('/')[0]
  const slugRe = new RegExp(`(?<![A-Za-z0-9_.-])${owner}/[A-Za-z0-9_.-]+`, 'g')
  const beforeSlugs = new Set(before.match(slugRe) ?? [])
  for (const slug of after.match(slugRe) ?? []) {
    const key = `github.com/${slug.replace(/\.git$/, '')}`.toLowerCase()
    if (
      !beforeSlugs.has(slug) &&
      !reviewed.some((p) => key === p || key.startsWith(`${p}/`) || key.startsWith(`${p}.`))
    ) {
      found.push({ kind: 'produced-name', value: key, path })
    }
  }
  return [...new Map(found.map((f) => [f.value, f])).values()]
}

/** Path plan for one tree: refusals are computed from paths alone, before any object is written. */
export function planPaths(mapper, label, paths) {
  const problems = []
  const dest = new Map()
  const source = new Map()
  for (const path of [...paths].sort()) {
    const to = mapper.mapPath(path)
    dest.set(path, to)
    if (!SAFE(to)) {
      problems.push({ tree: label, kind: 'unsafe-path', path: to, sources: [path] })
    }
    source.set(to, [...(source.get(to) ?? []), path])
  }
  for (const [to, from] of source) {
    if (from.length > 1) {
      problems.push({ tree: label, kind: 'duplicate-destination', path: to, sources: from })
    }
  }
  const folded = new Map()
  for (const to of source.keys()) {
    folded.set(fold(to), [...(folded.get(fold(to)) ?? []), to])
  }
  const renamed = (to) => source.get(to).some((p) => p !== to)
  for (const group of folded.values()) {
    if (group.length > 1 && group.some(renamed)) {
      problems.push({
        tree: label,
        kind: 'case-fold-collision',
        path: group[0],
        sources: group.flatMap((g) => source.get(g))
      })
    }
  }
  const dirs = new Map()
  for (const to of source.keys()) {
    const parts = to.split('/')
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      dirs.set(fold(dir), [...(dirs.get(fold(dir)) ?? []), to])
    }
  }
  for (const to of source.keys()) {
    const under = dirs.get(fold(to))
    if (under && (renamed(to) || under.some(renamed))) {
      problems.push({
        tree: label,
        kind: 'file-directory-collision',
        path: to,
        sources: [...source.get(to), ...under.flatMap((u) => source.get(u))]
      })
    }
  }
  return { dest, source, problems }
}

// write: false computes the same trees and object ids without writing any object (a pre-merge check
// that may still refuse, such as the integration plan, must leave the repository unchanged).
export function normalize(mapper, repo, commits, selectors = [], { write = true } = {}) {
  const labels = Object.keys(commits).sort()
  const listed = Object.fromEntries(labels.map((l) => [l, lsTree(repo, commits[l])]))
  const plans = Object.fromEntries(labels.map((l) => [l, planPaths(mapper, l, listed[l].keys())]))
  const problems = labels.flatMap((l) => plans[l].problems)
  if (problems.length) {
    return { status: 'refused', version: mapper.version, problems }
  }
  const cache = new Map()
  const stats = { opaque: new Set() }
  const pending = []
  for (const l of labels) {
    const hits = grepCandidates(repo, commits[l])
    for (const [path, [mode, kind, oid]] of listed[l]) {
      const symlink = mode === '120000'
      if (kind === 'blob' && (hits.has(path) || symlink) && !cache.has(`${path}\0${oid}`)) {
        pending.push({ path, oid, symlink })
        cache.set(`${path}\0${oid}`, null)
      }
    }
  }
  const blobs = readBlobs(repo, [
    ...new Set([...pending.map((p) => p.oid), ...generatedObjectIds(listed)])
  ])
  // Fail closed before writing: unreviewed external-shaped names and unclassified words.
  const gate = []
  for (const l of labels) {
    const manifests = [...listed[l]].filter(([p]) => /(^|\/)package\.json$/.test(p))
    const workspace = new Set()
    for (const [, [, , oid]] of manifests) {
      const bytes = blobs.get(oid) ?? readBlobs(repo, [oid]).get(oid)
      try {
        const name = JSON.parse(bytes.toString('utf8')).name
        if (name) {
          workspace.add(name)
        }
      } catch {
        // not a manifest
      }
    }
    for (const p of pending) {
      if (
        !listed[l].has(p.path) ||
        listed[l].get(p.path)[2] !== p.oid ||
        mapper.pathException(p.path)
      ) {
        continue
      }
      const text = textOf(p.path, blobs.get(p.oid))
      if (text === null) {
        continue
      }
      gate.push(
        ...externalCandidates(mapper, p.path, text, workspace).map((c) => ({ tree: l, ...c }))
      )
      const output = mapper.literalException(p.path)
        ? mapper.mapCode(text)
        : mapper.mapText(text, p.path)
      gate.push(...producedNames(mapper, p.path, text, output).map((c) => ({ tree: l, ...c })))
      const mapped = mapper.literalException(p.path)
        ? segments(mapper.mapCode(text))
            .filter((x) => x.kind !== 'literal')
            .map((x) => x.text)
            .join('\n')
        : mapper.mapText(text, p.path)
      for (const f of mapper.residuals(mapped, p.path).found) {
        gate.push({ tree: l, kind: 'unclassified-name', path: p.path, value: f.context })
      }
    }
  }
  for (const l of labels) {
    for (const path of listed[l].keys()) {
      if (mapper.pathException(path) || mapper.literalException(path)) {
        continue
      }
      for (const f of mapper.residuals(mapper.mapPath(path)).found) {
        gate.push({ tree: l, kind: 'unclassified-name', path, value: f.context })
      }
    }
  }
  if (gate.length) {
    const unique = [...new Map(gate.map((g) => [`${g.kind}\0${g.value}\0${g.path}`, g])).values()]
    return {
      status: 'refused',
      version: mapper.version,
      problems: unique.slice(0, 200),
      total: unique.length
    }
  }
  const toWrite = []
  for (const p of pending) {
    const result = mapper.mapBytes(p.path, blobs.get(p.oid))
    if (result.kind === 'opaque') {
      stats.opaque.add(p.path)
    }
    if (result.changed && p.symlink) {
      const target = result.bytes.toString('utf8')
      if (
        target.startsWith('/') ||
        target.split('/').includes('..') !==
          blobs.get(p.oid).toString('utf8').split('/').includes('..')
      ) {
        return {
          status: 'refused',
          version: mapper.version,
          problems: [{ kind: 'unsafe-symlink-target', path: p.path, sources: [p.path] }]
        }
      }
    }
    if (result.changed) {
      toWrite.push({ key: `${p.path}\0${p.oid}`, bytes: result.bytes })
    }
  }
  const oids = writeBlobs(
    repo,
    toWrite.map((w) => w.bytes),
    write
  )
  toWrite.forEach((w, i) => cache.set(w.key, oids[i]))
  const mappedBytes = new Map(toWrite.map((w, i) => [oids[i], w.bytes]))
  const trees = {}
  const sources = {}
  let renamedPaths = 0
  let rewritten = 0
  for (const l of labels) {
    trees[l] = {}
    sources[l] = {}
    for (const [path, [mode, kind, oid]] of [...listed[l]].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const to = plans[l].dest.get(path)
      const mapped = cache.get(`${path}\0${oid}`) ?? oid
      trees[l][to] = [mode, kind, mapped]
      if (to !== path) {
        sources[l][to] = path
        renamedPaths++
      }
    }
  }
  for (const label of labels) {
    const tree = trees[label]
    const read = (oid) => {
      if (!blobs.has(oid) && !mappedBytes.has(oid)) {
        blobs.set(oid, readBlobs(repo, [oid]).get(oid))
      }
      return mappedBytes.get(oid) ?? blobs.get(oid)
    }
    assertGeneratedDeclarations(tree, read)
    refreshDerivedEntries(repo, tree, read, write)
    rewritten += [...listed[label]].filter(
      ([path, [, , oid]]) => tree[plans[label].dest.get(path)][2] !== oid
    ).length
  }
  return {
    status: 'clean',
    version: mapper.version,
    trees,
    sources,
    selectors: Object.fromEntries(selectors.map((s) => [s, mapper.mapPath(s)])),
    stats: {
      renamedPaths,
      rewrittenEntries: rewritten,
      opaqueKept: [...stats.opaque].sort()
    }
  }
}

function refreshDerivedEntries(repo, tree, read, write = true) {
  const plugin = refreshBundledPluginHashes(tree, read)
  const outputs = [
    ...(plugin ? [plugin] : []),
    ...refreshBundledSkillHashes(tree, read),
    ...refreshLockfileContentHashes(tree, read)
  ]
  for (const output of outputs) {
    tree[output.path][2] = writeBlobs(repo, [output.bytes], write)[0]
  }
  return outputs.length
}

export function refreshDerivedOutputs(repo, revision) {
  const tree = Object.fromEntries(lsTree(repo, revision))
  const blobs = new Map()
  const read = (oid) => {
    if (!blobs.has(oid)) {
      blobs.set(oid, readBlobs(repo, [oid]).get(oid))
    }
    return blobs.get(oid)
  }
  const changed = refreshDerivedEntries(repo, tree, read)
  return { status: 'clean', tree: writeTree(repo, tree), changed }
}

/** The renamed tree of one commit (paths and text), written as a git tree object; nothing else changes. */
export function applyToCommit(mapper, repo, commit) {
  const result = normalize(mapper, repo, { U: commit })
  if (result.status !== 'clean') {
    return result
  }
  return {
    status: 'clean',
    version: mapper.version,
    tree: writeTree(repo, result.trees.U),
    stats: result.stats
  }
}

function writeTree(repo, entries) {
  const dir = mkdtempSync(join(tmpdir(), 'unity-generic-rename-index-'))
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') }
    const info = Object.entries(entries)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, [mode, , oid]]) => `${mode} ${oid}\t${path}\0`)
      .join('')
    for (const args of [
      ['read-tree', '--empty'],
      ['update-index', '-z', '--index-info']
    ]) {
      const r = spawnSync(GIT, ['-C', repo, ...args], { env, input: info, maxBuffer: 2 ** 31 })
      if (r.status !== 0) {
        throw new Error(`git ${args[0]} failed: ${r.stderr.toString()}`)
      }
    }
    const result = spawnSync(GIT, ['-C', repo, 'write-tree'], { env })
    if (result.status !== 0) {
      throw new Error(`git write-tree failed: ${result.stderr.toString()}`)
    }
    return result.stdout.toString().trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** What the mapping would leave in a tree: maps every path and text blob in memory, then scans. */
export function inventory(mapper, repo, commit) {
  const listed = lsTree(repo, commit)
  const hits = grepCandidates(repo, commit)
  const blobs = readBlobs(repo, [
    ...new Set(
      [...listed].filter(([p, [, k]]) => k === 'blob' && hits.has(p)).map(([, [, , o]]) => o)
    )
  ])
  const out = {
    commit,
    version: mapper.version,
    entries: listed.size,
    renamedPaths: 0,
    rewrittenBlobs: 0,
    pathExceptions: {},
    tokenExceptions: {},
    opaque: [],
    residuals: []
  }
  const count = (bag, k) => (bag[k] = (bag[k] ?? 0) + 1)
  for (const [path, [, kind, oid]] of [...listed].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const exception = mapper.pathException(path)
    if (exception) {
      count(out.pathExceptions, exception)
      continue
    }
    const to = mapper.mapPath(path)
    out.renamedPaths += to !== path ? 1 : 0
    const p = mapper.residuals(mapper.literalException(path) ? '' : to)
    p.found.forEach((f) =>
      out.residuals.push({ path, where: 'path', word: f.word, context: f.context })
    )
    if (kind !== 'blob' || !hits.has(path)) {
      continue
    }
    const r = mapper.mapBytes(path, blobs.get(oid))
    if (r.kind === 'opaque') {
      out.opaque.push(path)
      continue
    }
    out.rewrittenBlobs += r.changed ? 1 : 0
    const decoded = r.bytes.toString('utf8')
    const literalMode = mapper.literalException(path)
    if (literalMode) {
      count(out.pathExceptions, literalMode)
    }
    const t = mapper.residuals(
      literalMode
        ? segments(decoded)
            .filter((seg) => seg.kind !== 'literal')
            .map((seg) => seg.text)
            .join('\n')
        : decoded,
      path
    )
    t.kept.forEach((k) => count(out.tokenExceptions, k))
    t.found.forEach((f) =>
      out.residuals.push({ path, where: 'text', word: f.word, context: f.context })
    )
  }
  return out
}

/** Every old-name occurrence left in a tree's paths and decodable text, minus the exceptions. */
export function residualScan(mapper, repo, commit) {
  const listed = lsTree(repo, commit)
  const hits = grepCandidates(repo, commit)
  const rows = []
  const kept = {}
  const opaque = []
  const candidates = [...listed].filter(([path, [, kind]]) => kind === 'blob' && hits.has(path))
  const blobs = readBlobs(repo, [...new Set(candidates.map(([, [, , oid]]) => oid))])
  for (const [path] of [...listed].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const exception = mapper.pathException(path)
    if (exception) {
      kept[exception] = (kept[exception] ?? 0) + 1
      continue
    }
    const literalMode = mapper.literalException(path)
    const p = mapper.residuals(literalMode ? '' : path)
    for (const f of p.found) {
      rows.push({ path, where: 'path', context: f.context })
    }
    p.kept.forEach((k) => (kept[k] = (kept[k] ?? 0) + 1))
    if (!hits.has(path)) {
      continue
    }
    const text = textOf(path, blobs.get(listed.get(path)[2]))
    if (text === null) {
      opaque.push(path)
      continue
    }
    const r = mapper.residuals(
      literalMode
        ? segments(text)
            .filter((seg) => seg.kind !== 'literal')
            .map((seg) => seg.text)
            .join('\n')
        : text,
      path
    )
    r.kept.forEach((k) => (kept[k] = (kept[k] ?? 0) + 1))
    for (const f of r.found) {
      rows.push({ path, where: 'text', context: f.context })
    }
  }
  return { commit, version: mapper.version, residuals: rows, exceptionsKept: kept, opaque }
}
