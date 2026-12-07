// Whole-tree scans of the generic rename (see generic-rename-tree.mjs): what the mapping would leave
// in a tree (inventory) and the residual scan that gates every sync output.
import { segments, textOf } from './generic-rename-lexer.mjs'
import { gitBinary, grepCandidates, lsTree, readBlobs } from './generic-rename-tree.mjs'
import {
  gitRecords,
  rowSlices,
  temporaryTreeStore,
  openTreeStore,
  reportList,
  materializeReport
} from './tree-store.mjs'

/** What the mapping would leave in a tree: maps every path and text blob in memory, then scans. */
export function inventory(mapper, repo, commit) {
  const listed = lsTree(repo, commit)
  const hits = grepCandidates(repo, commit, mapper.needles ?? [mapper.old.lower])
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
    const to = mapper.mapPath(path)
    out.renamedPaths += to !== path ? 1 : 0
    const p = mapper.residuals(mapper.renamablePath(to))
    p.found.forEach((f) =>
      out.residuals.push({ path, where: 'path', word: f.word, context: f.context })
    )
    if (exception) {
      count(out.pathExceptions, exception)
      continue
    }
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
// The tree and the grep hits live in a disk-backed store; text blobs are read in slices bounded by
// bytes, in path order, so the rows come out in the same order as a whole-tree scan.
export function residualScan(mapper, repo, commit, { store: file } = {}) {
  const store = file ? openTreeStore(file) : temporaryTreeStore()
  try {
    const gitArgv = [gitBinary(), '-C', repo]
    const tree = store.load('R', gitArgv, commit)
    const prefix = `${commit}:`
    const insHit = store.db.prepare(`INSERT OR IGNORE INTO pathset (name, path) VALUES ('hits', ?)`)
    store.transaction(() => {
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
          commit
        ],
        { ok: [0, 1] }
      )) {
        if (hit) {
          insHit.run(hit.startsWith(prefix) ? hit.slice(prefix.length) : hit)
        }
      }
    })
    const isHit = store.db.prepare(`SELECT 1 AS x FROM pathset WHERE name = 'hits' AND path = ?`)
    store.db.exec(
      'DROP TABLE IF EXISTS temp.rs_rows; DROP TABLE IF EXISTS temp.rs_opaque; CREATE TEMP TABLE rs_rows (seq INTEGER PRIMARY KEY, json TEXT); CREATE TEMP TABLE rs_opaque (seq INTEGER PRIMARY KEY, json TEXT)'
    )
    const addRow = store.db.prepare('INSERT INTO rs_rows (json) VALUES (?)')
    const addOpaque = store.db.prepare('INSERT INTO rs_opaque (json) VALUES (?)')
    const rows = { push: (row) => addRow.run(JSON.stringify(row)) }
    const opaque = { push: (path) => addOpaque.run(JSON.stringify(path)) }
    const kept = {}
    const scan = (path, bytes) => {
      const exception = mapper.pathException(path)
      const p = mapper.residuals(mapper.renamablePath(path))
      for (const f of p.found) {
        rows.push({ path, where: 'path', context: f.context })
      }
      p.kept.forEach((k) => (kept[k] = (kept[k] ?? 0) + 1))
      if (exception) {
        kept[exception] = (kept[exception] ?? 0) + 1
        return
      }
      const literalMode = mapper.literalException(path)
      if (bytes === null) {
        return
      }
      const text = textOf(path, bytes)
      if (text === null) {
        opaque.push(path)
        return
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
    let batch = []
    const flush = () => {
      for (const { rows: slice, blobs } of rowSlices(gitArgv, batch)) {
        for (const e of slice) {
          scan(e.path, e.oid == null ? null : blobs.get(e.oid))
        }
      }
      batch = []
    }
    for (const [path, [, kind, oid]] of tree.entries()) {
      const needsText =
        kind === 'blob' && !mapper.pathException(path) && isHit.get(path) !== undefined
      batch.push({ path, oid: needsText ? oid : null })
      if (batch.length === 2000) {
        flush()
      }
    }
    flush()
    const values = function* (table) {
      for (const r of store.db.prepare(`SELECT json FROM ${table} ORDER BY seq`).iterate()) {
        yield JSON.parse(r.json)
      }
    }
    const result = {
      commit,
      version: mapper.version,
      residuals: reportList(store, values('rs_rows')),
      exceptionsKept: kept,
      opaque: reportList(store, values('rs_opaque'))
    }
    return file ? result : materializeReport(store, result)
  } finally {
    store.close()
  }
}
