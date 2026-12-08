// Disk-backed trees of one sync run (SY_06, S16d part 2); the same SQLite file and schema as
// tree-store.py, so the generic rename writes the normalized trees where sync.py reads them.
// Listings are streamed from git through a file and read in bounded pieces; blobs are read in slices
// bounded by bytes. node:sqlite is loaded only when a store is opened.
import {
  closeSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeSync,
  readFileSync
} from 'node:fs'
import { spawnSync } from './git-process.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// SQLite page cache of the tree store, per schema (main and temp): a cache fills with the pages a run
// touches, so up to its cap it holds memory in proportion to the files. At 4 MiB per schema the two
// caches filled only between 20,000 and 200,000 files and made the normalization's peak RSS grow by
// 14-17 MB for 10x the files (SY_06 proof, 16 MiB bound). At 1 MiB both are full well below 20,000
// files, so the peak no longer depends on the tree size; the store's tables stay on disk either way.
const PAGE_CACHE_KIB = 1024
const READ_BYTES = 1 << 16
const BATCH = 2000
export const SLICE_BYTES = 32 << 20
let sideLimit
export const fold = (p) => p.normalize('NFC').toLowerCase()

export function fileDiagnostic(parts) {
  const directory = mkdtempSync(join(tmpdir(), 'tree-diagnostic-'))
  const file = join(directory, 'message')
  const fd = openSync(file, 'w')
  let complete = false
  try {
    for (const part of parts) {
      writeSync(fd, part)
    }
    complete = true
  } finally {
    closeSync(fd)
    if (!complete) {
      rmSync(directory, { recursive: true, force: true })
    }
  }
  const error = new Error('generic-rename: generated outputs need declarations')
  error.diagnosticFile = file
  error.diagnosticDirectory = directory
  return error
}

export function materializeDiagnostic(error) {
  if (!error.diagnosticFile) {
    return error
  }
  try {
    return new Error(readFileSync(error.diagnosticFile, 'utf8'))
  } finally {
    rmSync(error.diagnosticDirectory, { recursive: true, force: true })
  }
}

export function emitDiagnostic(error) {
  const fd = openSync(error.diagnosticFile, 'r')
  try {
    writeSync(2, 'Error: ')
    const buffer = Buffer.allocUnsafe(READ_BYTES)
    let n
    while ((n = readSync(fd, buffer, 0, buffer.length, null))) {
      writeSync(2, buffer.subarray(0, n))
    }
    writeSync(2, `\n${error.stack.split('\n').slice(1).join('\n')}\n`)
  } finally {
    closeSync(fd)
    rmSync(error.diagnosticDirectory, { recursive: true, force: true })
  }
}

export function boundedBlobReader(read, budget = 32 << 20) {
  const blobs = new Map()
  let cachedBytes = 0
  return (oid) => {
    if (blobs.has(oid)) {
      return blobs.get(oid)
    }
    const bytes = read(oid)
    const cost = bytes.length + 256
    while (blobs.size && (cachedBytes + cost > budget || blobs.size >= 1024)) {
      const first = blobs.keys().next().value
      cachedBytes -= blobs.get(first).length + 256
      blobs.delete(first)
    }
    if (cost <= budget) {
      blobs.set(oid, bytes)
      cachedBytes += cost
    }
    return bytes
  }
}

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tree (label TEXT NOT NULL, path TEXT NOT NULL, mode TEXT, kind TEXT, oid TEXT, seq INTEGER,
    PRIMARY KEY (label, path)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS source (label TEXT NOT NULL, path TEXT NOT NULL, origin TEXT NOT NULL,
    PRIMARY KEY (label, path)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS pathset (name TEXT NOT NULL, path TEXT NOT NULL, value TEXT,
    PRIMARY KEY (name, path)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS pathset_value ON pathset (name, value);
  CREATE INDEX IF NOT EXISTS tree_sequence ON tree (label, seq);
  CREATE TABLE IF NOT EXISTS report_values (id TEXT, seq INTEGER, json TEXT NOT NULL,
    PRIMARY KEY (id, seq)) WITHOUT ROWID;
`

export function reportList(store, values) {
  return store.transaction(() => {
    const id = randomUUID()
    const insert = store.db.prepare('INSERT INTO report_values VALUES (?, ?, ?)')
    let count = 0
    for (const value of values) {
      insert.run(id, count++, JSON.stringify(value))
    }
    return { __syncReportArray_v1: { id, count } }
  })
}

export function* reportValues(store, value) {
  for (const row of store.db
    .prepare('SELECT json FROM report_values WHERE id = ? ORDER BY seq')
    .iterate(value.__syncReportArray_v1.id)) {
    yield JSON.parse(row.json)
  }
}

export function materializeReport(store, value) {
  if (value?.__syncReportArray_v1) {
    return [
      ...store.db
        .prepare('SELECT json FROM report_values WHERE id = ? ORDER BY seq')
        .iterate(value.__syncReportArray_v1.id)
    ].map((row) => materializeReport(store, JSON.parse(row.json)))
  }
  if (Array.isArray(value)) {
    return value.map((v) => materializeReport(store, v))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, materializeReport(store, v)])
    )
  }
  return value
}

// Runs git with stdout into a file, then yields the NUL-separated records in bounded reads.
export function* gitRecords(git, args, { ok = [0] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tree-store-'))
  const file = join(dir, 'out')
  try {
    const out = openSync(file, 'w')
    let r
    try {
      r = spawnSync(git[0], [...git.slice(1), ...args], { stdio: ['ignore', out, 'pipe'] })
    } finally {
      closeSync(out)
    }
    if (!ok.includes(r.status)) {
      throw new Error(`git ${args[0]} failed: ${r.stderr?.toString()}`)
    }
    if (r.status !== 0) {
      return
    }
    const fd = openSync(file, 'r')
    try {
      // A record split across reads is kept as pieces and joined once, when its NUL arrives.
      // One read buffer for the whole listing (records are decoded before the next read); only the
      // unfinished tail of a read is copied.
      const pieces = []
      const buffer = Buffer.allocUnsafe(READ_BYTES)
      for (;;) {
        const n = readSync(fd, buffer, 0, READ_BYTES, null)
        if (!n) {
          break
        }
        let data = buffer.subarray(0, n)
        let at
        while ((at = data.indexOf(0)) !== -1) {
          pieces.push(data.subarray(0, at))
          yield (pieces.length === 1 ? pieces[0] : Buffer.concat(pieces)).toString('utf8')
          pieces.length = 0
          data = data.subarray(at + 1)
        }
        if (data.length) {
          pieces.push(Buffer.from(data))
        }
      }
      if (pieces.length) {
        yield Buffer.concat(pieces).toString('utf8')
      }
    } finally {
      closeSync(fd)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function catFile(git, args, input, maxBuffer) {
  const r = spawnSync(git[0], [...git.slice(1), 'cat-file', ...args], { input, maxBuffer })
  if (r.status !== 0) {
    throw new Error(`git cat-file failed: ${r.stderr.toString()}`)
  }
  return r.stdout
}
function readBatch(git, oids, total) {
  if (!oids.length) {
    return new Map()
  }
  const raw = catFile(git, ['--batch'], `${oids.join('\n')}\n`, total + oids.length * 128 + 1024)
  const out = new Map()
  let at = 0
  for (const oid of oids) {
    const eol = raw.indexOf(10, at)
    const [, kind, size] = raw.subarray(at, eol).toString().split(' ')
    if (kind !== 'blob') {
      throw new Error(`generic-rename: ${oid} is not a blob`)
    }
    out.set(oid, raw.subarray(eol + 1, eol + 1 + Number(size)))
    at = eol + 2 + Number(size)
  }
  return out
}

// Rows (each with an `oid`) in their order, grouped into consecutive slices whose distinct blobs fit a
// byte budget (a blob above the budget comes alone); yields {rows, blobs: Map oid -> Buffer}. Sizes
// come first from --batch-check, so no slice is read blind.
export function* rowSlices(git, rows, budget = SLICE_BYTES) {
  sideLimit ??= JSON.parse(
    readFileSync(new URL('./merge-limits.json', import.meta.url))
  ).maxSideBytes
  for (let start = 0; start < rows.length; start += BATCH) {
    const window = rows.slice(start, start + BATCH)
    const distinct = [...new Set(window.map((r) => r.oid).filter((oid) => oid != null))]
    const sizes = new Map()
    ;(distinct.length
      ? catFile(git, ['--batch-check'], `${distinct.join('\n')}\n`, 1 << 24)
      : Buffer.alloc(0)
    )
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean)
      .forEach((line, i) => {
        const [, kind, size] = line.split(' ')
        if (kind !== 'blob') {
          throw new Error(`generic-rename: ${distinct[i]} is not a blob`)
        }
        if (!Number.isSafeInteger(Number(size)) || Number(size) < 0 || Number(size) > sideLimit) {
          throw new Error('generic-rename: blob exceeds supported side bytes')
        }
        sizes.set(distinct[i], Number(size))
      })
    let slice = []
    let oids = new Set()
    let total = 0
    for (const row of window) {
      const add = row.oid == null || oids.has(row.oid) ? 0 : sizes.get(row.oid)
      if (slice.length && total + add > budget) {
        yield { rows: slice, blobs: readBatch(git, [...oids], total) }
        slice = []
        oids = new Set()
        total = 0
      }
      slice.push(row)
      if (row.oid != null && !oids.has(row.oid)) {
        oids.add(row.oid)
        total += sizes.get(row.oid)
      }
    }
    if (slice.length) {
      yield { rows: slice, blobs: readBatch(git, [...oids], total) }
    }
  }
}
export function* blobSlices(git, oids, budget = SLICE_BYTES) {
  for (const { blobs } of rowSlices(
    git,
    oids.map((oid) => ({ oid })),
    budget
  )) {
    yield blobs
  }
}

class TreeView {
  constructor(store, label) {
    this.store = store
    this.label = label
  }
  get(path) {
    const row = this.store.q.get.get(this.label, path)
    return row ? [row.mode, row.kind, row.oid] : undefined
  }
  has(path) {
    return this.store.q.get.get(this.label, path) !== undefined
  }
  set(path, [mode, kind, oid]) {
    this.store.q.upsert.run(this.label, path, mode, kind, oid, null)
  }
  // The order the entries were produced in (seq) when the producer recorded one, else path order.
  *entries() {
    const ordered = this.store.q.hasSeq.get(this.label) !== undefined
    let after = ordered ? -1 : ''
    for (;;) {
      const rows = (ordered ? this.store.q.pageSeq : this.store.q.pagePath).all(this.label, after)
      if (!rows.length) {
        return
      }
      for (const r of rows) {
        yield [r.path, [r.mode, r.kind, r.oid]]
        after = ordered ? r.seq : r.path
      }
    }
  }
  get size() {
    return this.store.db.prepare('SELECT count(*) AS n FROM tree WHERE label = ?').get(this.label).n
  }
}

export function openTreeStore(file) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = FILE;
    PRAGMA cache_size = -${PAGE_CACHE_KIB}; PRAGMA temp.cache_size = -${PAGE_CACHE_KIB}; ${SCHEMA}`)
  const q = {
    get: db.prepare('SELECT mode, kind, oid FROM tree WHERE label = ? AND path = ?'),
    upsert: db.prepare(
      `INSERT INTO tree (label, path, mode, kind, oid, seq) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (label, path) DO UPDATE SET mode = excluded.mode, kind = excluded.kind, oid = excluded.oid`
    ),
    insert: db.prepare(
      'INSERT INTO tree (label, path, mode, kind, oid, seq) VALUES (?, ?, ?, ?, ?, ?)'
    ),
    hasSeq: db.prepare('SELECT 1 AS x FROM tree WHERE label = ? AND seq IS NOT NULL LIMIT 1'),
    pageSeq: db.prepare(
      `SELECT path, mode, kind, oid, seq FROM tree WHERE label = ? AND seq > ? ORDER BY seq LIMIT ${BATCH}`
    ),
    pagePath: db.prepare(
      `SELECT path, mode, kind, oid FROM tree WHERE label = ? AND path > ? ORDER BY path LIMIT ${BATCH}`
    ),
    source: db.prepare('INSERT OR REPLACE INTO source (label, path, origin) VALUES (?, ?, ?)')
  }
  const store = {
    db,
    q,
    view: (label) => new TreeView(store, label),
    clear(label) {
      db.prepare('DELETE FROM tree WHERE label = ?').run(label)
      db.prepare('DELETE FROM source WHERE label = ?').run(label)
    },
    // `git ls-tree -r -z --full-tree REV`, streamed into the store.
    load(label, git, rev) {
      store.clear(label)
      store.transaction(() => {
        for (const record of gitRecords(git, ['ls-tree', '-r', '-z', '--full-tree', rev])) {
          if (!record) {
            continue
          }
          const tab = record.indexOf('\t')
          const [mode, kind, oid] = record.slice(0, tab).split(' ')
          q.insert.run(label, record.slice(tab + 1), mode, kind, oid, null)
        }
      })
      return store.view(label)
    },
    transaction(fn) {
      if (db.isTransaction) {
        return fn()
      }
      db.exec('BEGIN')
      try {
        const out = fn()
        db.exec('COMMIT')
        return out
      } catch (error) {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
        throw error
      }
    },
    close: () => db.close()
  }
  return store
}

// A store in a private temporary directory, for callers that do not share one.
export function temporaryTreeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'tree-store-'))
  const store = openTreeStore(join(dir, 'trees.sqlite'))
  const close = store.close
  store.close = () => {
    close()
    rmSync(dir, { recursive: true, force: true })
  }
  return store
}

// Paths whose entry differs between two labels, absence included, in path order.
export function* changedPaths(store, a, b) {
  const rows = store.db
    .prepare(
      `SELECT x.path AS path FROM tree x LEFT JOIN tree y ON y.label = ? AND y.path = x.path
        WHERE x.label = ? AND (y.path IS NULL OR y.mode != x.mode OR y.kind != x.kind OR y.oid != x.oid)
       UNION
       SELECT y.path FROM tree y LEFT JOIN tree x ON x.label = ? AND x.path = y.path
        WHERE y.label = ? AND x.path IS NULL
       ORDER BY 1`
    )
    .iterate(b, a, a, b)
  for (const r of rows) {
    yield r.path
  }
}

// A Set-like path set kept in the store (has/add/iteration in path order).
export function storedSet(store, name) {
  const { db } = store
  db.prepare('DELETE FROM pathset WHERE name = ?').run(name)
  const has = db.prepare('SELECT 1 AS x FROM pathset WHERE name = ? AND path = ?')
  const add = db.prepare('INSERT OR IGNORE INTO pathset (name, path) VALUES (?, ?)')
  const page = db.prepare(
    `SELECT path FROM pathset WHERE name = ? AND path > ? ORDER BY path LIMIT ${BATCH}`
  )
  return {
    has: (path) => has.get(name, path) !== undefined,
    add(path) {
      add.run(name, path)
      return this
    },
    *[Symbol.iterator]() {
      let after = ''
      for (;;) {
        const rows = page.all(name, after)
        if (!rows.length) {
          return
        }
        for (const r of rows) {
          yield r.path
          after = r.path
        }
      }
    }
  }
}
