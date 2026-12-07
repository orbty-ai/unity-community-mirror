import { reportList, materializeReport } from './tree-store.mjs'
const SAFE = (p) =>
  p.length > 0 &&
  !p.startsWith('/') &&
  !p.includes('\\') &&
  !p.includes('\0') &&
  p.split('/').every((s) => s && s !== '.' && s !== '..')
export const fold = (p) => p.normalize('NFC').toLowerCase()

/** Path plan for one tree: refusals are computed from paths alone, before any object is written. */
export function planPaths(mapper, label, paths) {
  const problems = []
  const dest = new Map()
  const source = new Map()
  const directorySources = new Map()
  const legalDirectories = new Set()
  for (const path of [...paths].sort()) {
    const to = mapper.mapPath(path)
    const fromParts = path.split('/')
    const toParts = to.split('/')
    if (mapper.pathException?.(path) === 'license-attribution') {
      for (let i = 1; i < fromParts.length; i++) {
        legalDirectories.add(fromParts.slice(0, i).join('/'))
      }
    }
    for (let i = 1; i < fromParts.length; i++) {
      const target = toParts.slice(0, i).join('/')
      const key = fold(target)
      if (!directorySources.has(key)) {
        directorySources.set(key, { target, sources: new Set() })
      }
      directorySources.get(key).sources.add(fromParts.slice(0, i).join('/'))
    }
    dest.set(path, to)
    if (!SAFE(to)) {
      problems.push({ tree: label, kind: 'unsafe-path', path: to, sources: [path] })
    }
    source.set(to, [...(source.get(to) ?? []), path])
  }
  for (const { target, sources } of directorySources.values()) {
    if (sources.size > 1 && [...sources].some((path) => legalDirectories.has(path))) {
      problems.push({
        tree: label,
        kind: 'legal-scope-collision',
        path: target,
        sources: [...sources].sort()
      })
    }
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

/**
 * planPaths over a disk-backed tree (SY_06, S16d part 2): the same problems in the same order, with
 * every per-path structure in temporary tables of the store instead of Maps. The destination of each
 * path is left in the store's pathset `dest:<label>` (path -> mapped path, value) for the caller.
 */
export function planPathsInStore(mapper, store, sourceLabel, label, options = {}) {
  return store.transaction(() => planInStore(mapper, store, sourceLabel, label, options))
}

function planInStore(mapper, store, sourceLabel, label, { streamed = false } = {}) {
  const { db } = store
  db.exec(`
    DROP TABLE IF EXISTS temp.pp_dest; DROP TABLE IF EXISTS temp.pp_dirkey; DROP TABLE IF EXISTS temp.pp_dirsrc;
    DROP TABLE IF EXISTS temp.pp_legal; DROP TABLE IF EXISTS temp.pp_dirs;
    CREATE TEMP TABLE pp_dest (seq INTEGER PRIMARY KEY, path TEXT NOT NULL, dest TEXT NOT NULL, destkey TEXT NOT NULL);
    CREATE INDEX temp.pp_dest_dest ON pp_dest (dest, seq);
    CREATE INDEX temp.pp_dest_key ON pp_dest (destkey, seq);
    CREATE TEMP TABLE pp_dirkey (key TEXT PRIMARY KEY, target TEXT NOT NULL, seq INTEGER NOT NULL) WITHOUT ROWID;
    CREATE TEMP TABLE pp_dirsrc (key TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY (key, source)) WITHOUT ROWID;
    CREATE TEMP TABLE pp_legal (dir TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TEMP TABLE pp_dirs (dirkey TEXT NOT NULL, destseq INTEGER NOT NULL, dest TEXT NOT NULL, PRIMARY KEY (dirkey, destseq)) WITHOUT ROWID;
  `)
  db.exec(
    'DROP TABLE IF EXISTS temp.pp_problems; CREATE TEMP TABLE pp_problems (seq INTEGER PRIMARY KEY, json TEXT)'
  )
  const insertProblem = db.prepare('INSERT INTO pp_problems (json) VALUES (?)')
  const problems = { push: (value) => insertProblem.run(JSON.stringify(value)) }
  const destName = `dest:${label}`
  db.prepare('DELETE FROM pathset WHERE name = ?').run(destName)
  const insDest = db.prepare('INSERT INTO pp_dest (seq, path, dest, destkey) VALUES (?, ?, ?, ?)')
  const insName = db.prepare('INSERT INTO pathset (name, path, value) VALUES (?, ?, ?)')
  const insDirKey = db.prepare(
    'INSERT OR IGNORE INTO pp_dirkey (key, target, seq) VALUES (?, ?, ?)'
  )
  const insDirSrc = db.prepare('INSERT OR IGNORE INTO pp_dirsrc (key, source) VALUES (?, ?)')
  const insLegal = db.prepare('INSERT OR IGNORE INTO pp_legal (dir) VALUES (?)')
  let seq = 0
  let dirSeq = 0
  store.transaction(() => {
    for (const [path] of store.view(sourceLabel).entries()) {
      const to = mapper.mapPath(path)
      const fromParts = path.split('/')
      const toParts = to.split('/')
      if (mapper.pathException?.(path) === 'license-attribution') {
        for (let i = 1; i < fromParts.length; i++) {
          insLegal.run(fromParts.slice(0, i).join('/'))
        }
      }
      for (let i = 1; i < fromParts.length; i++) {
        const target = toParts.slice(0, i).join('/')
        const key = fold(target)
        insDirKey.run(key, target, dirSeq++)
        insDirSrc.run(key, fromParts.slice(0, i).join('/'))
      }
      insDest.run(seq++, path, to, fold(to))
      insName.run(destName, path, to)
      if (!SAFE(to)) {
        problems.push({ tree: label, kind: 'unsafe-path', path: to, sources: [path] })
      }
    }
  })
  const sourcesOf = db.prepare('SELECT path FROM pp_dest WHERE dest = ? ORDER BY seq')
  const sources = (to) =>
    reportList(
      store,
      (function* () {
        for (const r of sourcesOf.iterate(to)) {
          yield r.path
        }
      })()
    )
  const renamedQ = db.prepare('SELECT 1 AS x FROM pp_dest WHERE dest = ? AND path != dest LIMIT 1')
  const renamed = (to) => renamedQ.get(to) !== undefined
  const dirSources = db.prepare('SELECT source FROM pp_dirsrc WHERE key = ? ORDER BY source')
  const legalSource = db.prepare(
    'SELECT 1 AS x FROM pp_dirsrc s JOIN pp_legal l ON l.dir = s.source WHERE s.key = ? LIMIT 1'
  )
  // Only keys with more than one source can collide; the others are never read back.
  for (const { key, target } of db
    .prepare(
      'SELECT k.key, k.target FROM pp_dirkey k WHERE (SELECT count(*) FROM pp_dirsrc s WHERE s.key = k.key) > 1 ORDER BY k.seq'
    )
    .iterate()) {
    if (legalSource.get(key) !== undefined) {
      problems.push({
        tree: label,
        kind: 'legal-scope-collision',
        path: target,
        sources: reportList(
          store,
          (function* () {
            for (const r of dirSources.iterate(key)) {
              yield r.source
            }
          })()
        )
      })
    }
  }
  // Destinations in the order of their first source (the Map insertion order of planPaths).
  const firstOrder =
    'SELECT dest, destkey, min(seq) AS first FROM pp_dest GROUP BY dest ORDER BY first'
  for (const { dest, n } of db
    .prepare(
      'SELECT dest, count(*) AS n, min(seq) AS first FROM pp_dest GROUP BY dest HAVING n > 1 ORDER BY first'
    )
    .iterate()) {
    problems.push({
      tree: label,
      kind: 'duplicate-destination',
      path: dest,
      sources: sources(dest)
    })
    void n
  }
  const groupOf = db.prepare(`SELECT dest FROM (${firstOrder}) WHERE destkey = ? ORDER BY first`)
  for (const { destkey } of db
    .prepare(
      `SELECT destkey, min(first) AS f, count(*) AS n FROM (${firstOrder}) GROUP BY destkey HAVING n > 1 ORDER BY f`
    )
    .iterate()) {
    let first
    let changed = false
    for (const r of groupOf.iterate(destkey)) {
      first ??= r.dest
      changed ||= renamed(r.dest)
    }
    if (changed) {
      problems.push({
        tree: label,
        kind: 'case-fold-collision',
        path: first,
        sources: reportList(
          store,
          (function* () {
            for (const g of groupOf.iterate(destkey)) {
              for (const r of sourcesOf.iterate(g.dest)) {
                yield r.path
              }
            }
          })()
        )
      })
    }
  }
  const insDirs = db.prepare(
    'INSERT OR IGNORE INTO pp_dirs (dirkey, destseq, dest) VALUES (?, ?, ?)'
  )
  store.transaction(() => {
    for (const { dest, first } of db.prepare(firstOrder).iterate()) {
      const parts = dest.split('/')
      for (let i = 1; i < parts.length; i++) {
        insDirs.run(fold(parts.slice(0, i).join('/')), first, dest)
      }
    }
  })
  const underQ = db.prepare('SELECT dest FROM pp_dirs WHERE dirkey = ? ORDER BY destseq')
  for (const { dest, destkey } of db.prepare(firstOrder).iterate()) {
    let present = false
    let changed = renamed(dest)
    for (const r of underQ.iterate(destkey)) {
      present = true
      changed ||= renamed(r.dest)
    }
    if (present && changed) {
      problems.push({
        tree: label,
        kind: 'file-directory-collision',
        path: dest,
        sources: reportList(
          store,
          (function* () {
            for (const r of sourcesOf.iterate(dest)) {
              yield r.path
            }
            for (const u of underQ.iterate(destkey)) {
              for (const r of sourcesOf.iterate(u.dest)) {
                yield r.path
              }
            }
          })()
        )
      })
    }
  }
  db.exec(`DROP TABLE temp.pp_dest; DROP TABLE temp.pp_dirkey; DROP TABLE temp.pp_dirsrc;
    DROP TABLE temp.pp_legal; DROP TABLE temp.pp_dirs;`)
  const result = reportList(
    store,
    (function* () {
      for (const row of db.prepare('SELECT json FROM pp_problems ORDER BY seq').iterate()) {
        yield JSON.parse(row.json)
      }
    })()
  )
  db.exec('DROP TABLE temp.pp_problems')
  return { problems: streamed ? result : materializeReport(store, result) }
}
