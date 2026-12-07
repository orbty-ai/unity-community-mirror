import { externalCandidates, producedNames } from './generic-rename-identities.mjs'
export { externalCandidates, producedNames } from './generic-rename-identities.mjs'
import { planPathsInStore } from './generic-rename-path-plan.mjs'
import {
  blobSlices,
  gitRecords,
  openTreeStore,
  rowSlices,
  temporaryTreeStore,
  reportList,
  reportValues,
  materializeReport,
  materializeDiagnostic,
  boundedBlobReader
} from './tree-store.mjs'
import { setEntry, entryOf } from './tree-entries.mjs'
export { planPaths } from './generic-rename-path-plan.mjs'
// Git tree operations of the generic rename (see generic-rename.mjs): normalize, apply, inventory,
// residual scan and the fail-closed gate for external-shaped names.
import { closeSync, openSync, writeFileSync, writeSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { segments, textOf } from './generic-rename-lexer.mjs'
import { refreshBundledPluginHashes } from './bundled-plugin-hashes.mjs'
import { refreshBundledSkillHashes } from './bundled-skill-hashes.mjs'
import { refreshLockfileContentHashes } from './lockfile-content-hashes.mjs'
import { assertGeneratedDeclarations } from './generated-artifacts.mjs'

// The git binary; the mapper sets it from the run's environment when it is compiled.
let GIT = 'git'
export function setGitBinary(binary) {
  GIT = binary
}
export const gitBinary = () => GIT
function git(repo, args, input) {
  const r = spawnSync(GIT, ['-C', repo, ...args], { input, maxBuffer: 2 ** 31 })
  if (r.status !== 0) {
    throw new Error(`git ${args[0]} failed: ${r.stderr.toString()}`)
  }
  return r.stdout
}
export function lsTree(repo, commit) {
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
export function grepCandidates(repo, commit, needle) {
  const r = spawnSync(
    GIT,
    [
      '-C',
      repo,
      'grep',
      '-l',
      '-z',
      '-i',
      '-a',
      '-F',
      ...[needle].flat().flatMap((value) => ['-e', value]),
      commit
    ],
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
export function readBlobs(repo, oids) {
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
  const dir = mkdtempSync(join(tmpdir(), 'generic-rename-'))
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

// write: false computes the same trees and object ids without writing any object (a pre-merge check
// that may still refuse, such as the integration plan, must leave the repository unchanged).
// SY_06 (S16d part 2): every per-path structure lives in a disk-backed store and blobs are read in
// slices bounded by bytes. With `store` (a SQLite file shared with sync.py) the normalized trees are
// written there under `${prefix}${label}` and only the summary is returned; without it the trees and
// sources are returned as before (small callers and tests).
export function normalize(
  mapper,
  repo,
  commits,
  selectors = [],
  { write = true, store: file, prefix = '' } = {}
) {
  const store = file ? openTreeStore(file) : temporaryTreeStore()
  try {
    const result = normalizeInStore(mapper, repo, commits, selectors, { write, store, prefix })
    if (file || result.status !== 'clean') {
      return file ? result : materializeReport(store, result)
    }
    const trees = {}
    const sources = {}
    for (const l of Object.keys(commits).sort()) {
      trees[l] = Object.fromEntries(store.view(`${prefix}${l}`).entries())
      sources[l] = Object.fromEntries(
        store.db
          .prepare(
            `SELECT s.path, s.origin FROM source s JOIN tree t ON t.label = s.label AND t.path = s.path
              WHERE s.label = ? ORDER BY t.seq`
          )
          .all(`${prefix}${l}`)
          .map((r) => [r.path, r.origin])
      )
    }
    const { selectors: mapped, stats, version, status } = result
    return materializeReport(store, { status, version, trees, sources, selectors: mapped, stats })
  } catch (error) {
    throw file ? error : materializeDiagnostic(error)
  } finally {
    store.close()
  }
}

function normalizeInStore(mapper, repo, commits, selectors, { write, store, prefix }) {
  const gitArgv = [GIT, '-C', repo]
  const labels = Object.keys(commits).sort()
  const src = (l) => `src:${prefix}${l}`
  const out = (l) => `${prefix}${l}`
  for (const l of labels) {
    store.load(src(l), gitArgv, commits[l])
  }
  const problems = reportList(
    store,
    (function* () {
      for (const l of labels) {
        yield* reportValues(
          store,
          planPathsInStore(mapper, store, src(l), l, { streamed: true }).problems
        )
      }
    })()
  )
  if (problems.__syncReportArray_v1.count) {
    return { status: 'refused', version: mapper.version, problems }
  }
  const { db } = store
  db.exec(`
    DROP TABLE IF EXISTS temp.nz_hits; DROP TABLE IF EXISTS temp.nz_pending; DROP TABLE IF EXISTS temp.nz_gate;
    DROP TABLE IF EXISTS temp.nz_mapped; DROP TABLE IF EXISTS temp.nz_opaque;
    CREATE TEMP TABLE nz_hits (label TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (label, path)) WITHOUT ROWID;
    CREATE TEMP TABLE nz_pending (seq INTEGER PRIMARY KEY, path TEXT NOT NULL, oid TEXT NOT NULL, symlink INTEGER NOT NULL,
      UNIQUE (path, oid));
    CREATE TEMP TABLE nz_gate (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, json TEXT NOT NULL);
    CREATE TEMP TABLE nz_mapped (path TEXT NOT NULL, oid TEXT NOT NULL, mapped TEXT NOT NULL, PRIMARY KEY (path, oid)) WITHOUT ROWID;
    CREATE INDEX temp.nz_mapped_oid ON nz_mapped (mapped);
    CREATE TEMP TABLE nz_opaque (path TEXT PRIMARY KEY) WITHOUT ROWID;
  `)
  const insHit = db.prepare('INSERT OR IGNORE INTO nz_hits (label, path) VALUES (?, ?)')
  const isHit = db.prepare('SELECT 1 AS x FROM nz_hits WHERE label = ? AND path = ?')
  const insPending = db.prepare(
    'INSERT OR IGNORE INTO nz_pending (seq, path, oid, symlink) VALUES (?, ?, ?, ?)'
  )
  let seq = 0
  store.transaction(() => {
    for (const l of labels) {
      const prefixOut = `${commits[l]}:`
      for (const hit of gitRecords(
        gitArgv,
        [
          'grep',
          '-l',
          '-z',
          '-i',
          '-a',
          '-F',
          ...(mapper.needles ?? [mapper.old.lower]).flatMap((value) => ['-e', value]),
          commits[l]
        ],
        { ok: [0, 1] }
      )) {
        if (hit) {
          insHit.run(l, hit.startsWith(prefixOut) ? hit.slice(prefixOut.length) : hit)
        }
      }
      for (const [path, [mode, kind, oid]] of store.view(src(l)).entries()) {
        const symlink = mode === '120000'
        if (kind === 'blob' && (symlink || isHit.get(l, path) !== undefined)) {
          insPending.run(seq++, path, oid, symlink ? 1 : 0)
        }
      }
    }
  })
  // Pending blobs, slice by slice in pending order, each slice bounded by bytes.
  const pendingPage = db.prepare(
    'SELECT seq, path, oid, symlink FROM nz_pending WHERE seq > ? ORDER BY seq LIMIT 2000'
  )
  function* pendingSlices() {
    let after = -1
    for (;;) {
      const rows = pendingPage.all(after)
      if (!rows.length) {
        return
      }
      after = rows.at(-1).seq
      yield* rowSlices(gitArgv, rows)
    }
  }
  const blobOf = (slice, row) => slice.blobs.get(row.oid)
  // Fail closed before writing: unreviewed external-shaped names and unclassified words. The order of
  // the findings is the order of the in-memory version: label by label, pending order, then paths.
  const upsertGate = db.prepare(
    'INSERT INTO nz_gate (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json'
  )
  const gate = (g) => upsertGate.run(`${g.kind}\0${g.value}\0${g.path}`, JSON.stringify(g))
  const entryOfSrc = db.prepare('SELECT oid FROM tree WHERE label = ? AND path = ?')
  let unsafeSymlink = null
  store.transaction(() => {
    for (const l of labels) {
      db.exec(
        'DROP TABLE IF EXISTS temp.nz_workspace; CREATE TEMP TABLE nz_workspace (name TEXT PRIMARY KEY) WITHOUT ROWID'
      )
      const addWorkspace = db.prepare('INSERT OR IGNORE INTO nz_workspace VALUES (?)')
      const hasWorkspace = db.prepare('SELECT 1 FROM nz_workspace WHERE name = ?')
      const workspace = { has: (name) => hasWorkspace.get(name) !== undefined }
      let manifests = []
      const flushManifests = () => {
        for (const { blobs } of rowSlices(gitArgv, manifests)) {
          for (const bytes of blobs.values()) {
            try {
              const name = JSON.parse(bytes.toString('utf8')).name
              if (typeof name === 'string' && name) {
                addWorkspace.run(name)
              }
            } catch {
              /* not a manifest */
            }
          }
        }
        manifests = []
      }
      for (const [p, [, , oid]] of store.view(src(l)).entries()) {
        if (/(^|\/)package\.json$/.test(p)) {
          manifests.push({ oid })
          if (manifests.length === 2000) {
            flushManifests()
          }
        }
      }
      flushManifests()
      for (const slice of pendingSlices()) {
        for (const p of slice.rows) {
          const bytes = blobOf(slice, p)
          if (l === labels[0] && p.symlink && unsafeSymlink === null) {
            const result = mapper.mapBytes(p.path, bytes)
            if (result.changed) {
              const target = result.bytes.toString('utf8')
              if (
                target.startsWith('/') ||
                target.split('/').includes('..') !==
                  bytes.toString('utf8').split('/').includes('..')
              ) {
                unsafeSymlink = p
              }
            }
          }
          const entry = entryOfSrc.get(src(l), p.path)
          if (!entry || entry.oid !== p.oid || mapper.pathException(p.path)) {
            continue
          }
          const text = textOf(p.path, bytes)
          if (text === null) {
            continue
          }
          for (const c of externalCandidates(mapper, p.path, text, workspace)) {
            gate({ tree: l, ...c })
          }
          const output = mapper.literalException(p.path)
            ? mapper.mapCode(text)
            : mapper.mapText(text, p.path)
          for (const c of producedNames(mapper, p.path, text, output)) {
            gate({ tree: l, ...c })
          }
          const mapped = mapper.literalException(p.path)
            ? segments(mapper.mapCode(text))
                .filter((x) => x.kind !== 'literal')
                .map((x) => x.text)
                .join('\n')
            : mapper.mapText(text, p.path)
          for (const f of mapper.residuals(mapped, p.path).found) {
            gate({ tree: l, kind: 'unclassified-name', path: p.path, value: f.context })
          }
        }
      }
    }
    for (const l of labels) {
      for (const [path] of store.view(src(l)).entries()) {
        for (const f of mapper.residuals(mapper.renamablePath(mapper.mapPath(path))).found) {
          gate({ tree: l, kind: 'unclassified-name', path, value: f.context })
        }
      }
    }
  })
  const total = db.prepare('SELECT count(*) AS n FROM nz_gate').get().n
  if (total) {
    return {
      status: 'refused',
      version: mapper.version,
      problems: db
        .prepare('SELECT json FROM nz_gate ORDER BY seq LIMIT 200')
        .all()
        .map((r) => JSON.parse(r.json)),
      total
    }
  }
  if (unsafeSymlink) {
    return {
      status: 'refused',
      version: mapper.version,
      problems: [
        { kind: 'unsafe-symlink-target', path: unsafeSymlink.path, sources: [unsafeSymlink.path] }
      ]
    }
  }
  // Mapped objects: each slice is mapped, hashed (and written when `write`) and only its id is kept.
  const insMapped = db.prepare(
    'INSERT OR REPLACE INTO nz_mapped (path, oid, mapped) VALUES (?, ?, ?)'
  )
  const insOpaque = db.prepare('INSERT OR IGNORE INTO nz_opaque (path) VALUES (?)')
  store.transaction(() => {
    for (const slice of pendingSlices()) {
      const toWrite = []
      for (const p of slice.rows) {
        const result = mapper.mapBytes(p.path, blobOf(slice, p))
        if (result.kind === 'opaque') {
          insOpaque.run(p.path)
        }
        if (result.changed) {
          toWrite.push({ p, bytes: result.bytes })
        }
      }
      const oids = writeBlobs(
        repo,
        toWrite.map((w) => w.bytes),
        write
      )
      toWrite.forEach((w, i) => insMapped.run(w.p.path, w.p.oid, oids[i]))
    }
  })
  // The normalized trees, in the order of their source paths (the order the in-memory trees had).
  const mappedOf = db.prepare('SELECT mapped FROM nz_mapped WHERE path = ? AND oid = ?')
  const destOf = db.prepare('SELECT value FROM pathset WHERE name = ? AND path = ?')
  let renamedPaths = 0
  store.transaction(() => {
    for (const l of labels) {
      store.clear(out(l))
      let order = 0
      for (const [path, [mode, kind, oid]] of store.view(src(l)).entries()) {
        const to = destOf.get(`dest:${l}`, path).value
        const mapped = mappedOf.get(path, oid)?.mapped ?? oid
        store.q.upsert.run(out(l), to, mode, kind, mapped, order++)
        if (to !== path) {
          store.q.source.run(out(l), to, path)
          renamedPaths++
        }
      }
    }
  })
  // A mapped object that was not written is rebuilt from its original when it is read.
  const originOf = db.prepare('SELECT path, oid FROM nz_mapped WHERE mapped = ? LIMIT 1')
  const read = (oid) => {
    const origin = originOf.get(oid)
    if (origin) {
      return mapper.mapBytes(origin.path, readBlobs(repo, [origin.oid]).get(origin.oid)).bytes
    }
    return readBlobs(repo, [oid]).get(oid)
  }
  const readMany = (oids) => {
    const result = new Map()
    const plain = []
    const origins = []
    for (const oid of oids) {
      const origin = originOf.get(oid)
      if (origin) {
        origins.push({ oid: origin.oid, path: origin.path, mapped: oid })
      } else {
        plain.push(oid)
      }
    }
    for (const { rows, blobs } of rowSlices(gitArgv, origins)) {
      for (const r of rows) {
        result.set(
          r.mapped,
          Buffer.from(mapper.mapBytes(r.path, blobs.get(r.oid)).bytes.subarray(0, 600))
        )
      }
    }
    for (const blobs of blobSlices(gitArgv, [...new Set(plain)])) {
      for (const [oid, bytes] of blobs) {
        result.set(oid, Buffer.from(bytes.subarray(0, 600)))
      }
    }
    return result
  }
  let rewritten = 0
  for (const label of labels) {
    const tree = store.view(out(label))
    store.transaction(() => assertGeneratedDeclarations(tree, read, readMany, store))
    refreshDerivedEntries(repo, tree, read, write)
    rewritten += db
      .prepare(
        `SELECT count(*) AS n FROM tree s JOIN pathset d ON d.name = ? AND d.path = s.path
           JOIN tree o ON o.label = ? AND o.path = d.value WHERE s.label = ? AND o.oid != s.oid`
      )
      .get(`dest:${label}`, out(label), src(label)).n
  }
  const opaqueKept = reportList(
    store,
    (function* () {
      for (const r of db.prepare('SELECT path FROM nz_opaque ORDER BY path').iterate()) {
        yield r.path
      }
    })()
  )
  for (const l of labels) {
    store.clear(src(l))
    db.prepare('DELETE FROM pathset WHERE name = ?').run(`dest:${l}`)
  }
  db.exec(`DROP TABLE temp.nz_hits; DROP TABLE temp.nz_pending; DROP TABLE temp.nz_gate;
    DROP TABLE temp.nz_mapped; DROP TABLE temp.nz_opaque;`)
  return {
    status: 'clean',
    version: mapper.version,
    selectors: Object.fromEntries(selectors.map((s) => [s, mapper.mapPath(s)])),
    stats: { renamedPaths, rewrittenEntries: rewritten, opaqueKept }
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
    const [mode, kind] = entryOf(tree, output.path)
    setEntry(tree, output.path, [mode, kind, writeBlobs(repo, [output.bytes], write)[0]])
  }
  return outputs.length
}

export function refreshDerivedOutputs(repo, revision) {
  // The tree is read into a disk-backed store; only the derived inputs it reads are cached.
  const store = temporaryTreeStore()
  try {
    const tree = store.load('R', [GIT, '-C', repo], revision)
    const read = boundedBlobReader((oid) => readBlobs(repo, [oid]).get(oid))
    const changed = refreshDerivedEntries(repo, tree, read)
    return { status: 'clean', tree: writeTree(repo, tree), changed }
  } finally {
    store.close()
  }
}

/** The renamed tree of one commit (paths and text), written as a git tree object; nothing else changes. */
export function applyToCommit(mapper, repo, commit) {
  const store = temporaryTreeStore()
  try {
    const result = normalizeInStore(mapper, repo, { U: commit }, [], {
      write: true,
      store,
      prefix: ''
    })
    if (result.status !== 'clean') {
      return materializeReport(store, result)
    }
    return {
      status: 'clean',
      version: mapper.version,
      tree: writeTree(repo, store.view('U')),
      stats: materializeReport(store, result.stats)
    }
  } catch (error) {
    throw materializeDiagnostic(error)
  } finally {
    store.close()
  }
}

// A tree object from entries (a plain object or a disk-backed view), the index fed from a file.
function writeTree(repo, entries) {
  const dir = mkdtempSync(join(tmpdir(), 'generic-rename-index-'))
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') }
    const infoFile = join(dir, 'info')
    const fd = openSync(infoFile, 'w')
    try {
      const rows =
        typeof entries.entries === 'function'
          ? entries.entries()
          : Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : 1))
      for (const [path, [mode, , oid]] of rows) {
        writeSync(fd, `${mode} ${oid}\t${path}\0`)
      }
    } finally {
      closeSync(fd)
    }
    for (const args of [
      ['read-tree', '--empty'],
      ['update-index', '-z', '--index-info']
    ]) {
      const input = args[0] === 'update-index' ? openSync(infoFile, 'r') : 'ignore'
      try {
        const r = spawnSync(GIT, ['-C', repo, ...args], { env, stdio: [input, 'ignore', 'pipe'] })
        if (r.status !== 0) {
          throw new Error(`git ${args[0]} failed: ${r.stderr.toString()}`)
        }
      } finally {
        if (typeof input === 'number') {
          closeSync(input)
        }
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

export { inventory, residualScan } from './generic-rename-scan.mjs'
