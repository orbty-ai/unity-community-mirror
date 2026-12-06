const SAFE = (p) =>
  p.length > 0 &&
  !p.startsWith('/') &&
  !p.includes('\\') &&
  !p.includes('\0') &&
  p.split('/').every((s) => s && s !== '.' && s !== '..')
const fold = (p) => p.normalize('NFC').toLowerCase()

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
