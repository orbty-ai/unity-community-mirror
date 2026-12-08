import { readFileSync } from 'node:fs'
const HERE = new URL('.', import.meta.url)

/**
 * Reviewed identity values of the upstream company's apps (see the spec's key pattern): from the sync
 * rules file the spec names, or already resolved by the caller from its own rules input (`keys` and
 * `values`, as appIdentitiesOf returns them).
 */
export function serviceAppIdentities(spec) {
  const config = spec.serviceAppIdentities
  if (!config) {
    return { keys: [], values: [], bytes: Buffer.alloc(0) }
  }
  if (Array.isArray(config.keys) && Array.isArray(config.values)) {
    const resolved = { keys: [...config.keys].sort(), values: ordered(config.values) }
    return { ...resolved, bytes: Buffer.from(JSON.stringify(resolved)) }
  }
  const bytes = readFileSync(new URL(config.rules, HERE))
  return { ...appIdentitiesOf(JSON.parse(bytes).files, config.roles), bytes }
}

// Longest first, so a value never loses to a shorter one it contains.
const ordered = (values) =>
  [...new Set(values)].sort((a, b) => b.length - a.length || (a < b ? -1 : 1))

/** App keys and their reviewed values in the rules' files, for the given source-identity roles. */
export function appIdentitiesOf(files, roleList) {
  // App keys: those whose reviewed source identity has an app role (E-connector); their values in
  // every locale stay as written, whatever key namespace account wording shares with them.
  const roles = new Set(roleList)
  const keys = new Set()
  for (const file of files) {
    for (const entry of file.sourceIdentities ?? []) {
      if (roles.has(entry.role)) {
        keys.add(entry.key)
      }
    }
  }
  const values = new Set()
  for (const file of files) {
    for (const entry of [...(file.sourceIdentities ?? []), ...(file.catalogIdentities ?? [])]) {
      if (keys.has(entry.key) && typeof entry.value === 'string') {
        values.add(entry.value)
      }
    }
  }
  return { keys: [...keys].sort(), values: ordered(values) }
}

// External-shaped names carrying the token: a URL host, a GitHub owner/repo, a dependency or a bare module
// specifier. Each must be in the reviewed inventory (generic-rename.json externalReviewed) with its
// decision; a new one fails closed instead of being renamed silently (an upstream dependency, a third-party
// host or protocol endpoint must byte-match the real external system).
// Any URL scheme that names a network host (web, socket, git, ssh, file transfer), with or without
// credentials before the host: an ssh or git remote is as external as a web page.
const HOST_RE =
  /\b(?:https?|wss?|ssh|git|s?ftp):\/\/(?:[A-Za-z0-9._~%!$&'()*+,;=:-]*@)?([A-Za-z0-9.-]+)/g
const GITHUB_RE = /\bgithub\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g
const SPECIFIER_RE =
  /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"./][^'"]*)['"]/gm
const packageName = (specifier) =>
  specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]
export function externalCandidates(mapper, path, text, workspaceNames) {
  if (mapper.externalCandidates) {
    return mapper.externalCandidates(path, text, workspaceNames)
  }
  const reviewed = mapper.spec.externalReviewed
  const TOKEN = mapper.tokenPattern
  const found = []
  const seen = (kind, value) => {
    if (!Object.hasOwn(reviewed[kind] ?? {}, value)) {
      found.push({ kind, value, path })
    }
  }
  const covered = (value) => mapper.residuals(value).found.length === 0
  for (const m of text.matchAll(HOST_RE)) {
    const host = m[1].replace(/\.$/, '')
    const ownService = mapper.originServiceDomains.some(
      (domain) => host.toLowerCase() === domain || host.toLowerCase().endsWith(`.${domain}`)
    )
    if (TOKEN.test(host) && !ownService) {
      seen('hosts', host)
    }
  }
  for (const m of text.matchAll(GITHUB_RE)) {
    const repo = `${m[1]}/${m[2].replace(/\.git$/, '')}`
    if (
      TOKEN.test(repo) &&
      m[1] !== 'apps' &&
      !covered(m[0]) &&
      // GitHub owners are case-insensitive (the upstream repository may be spelled in any case).
      m[1].toLowerCase() !==
        (mapper.spec.upstreamIdentity.sourceRepo ?? '').split('/')[0].toLowerCase()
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
  if (mapper.producedNames) {
    return mapper.producedNames(path, before, after)
  }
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
