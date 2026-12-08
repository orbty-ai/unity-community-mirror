import { serviceAppIdentities } from './generic-rename-identities.mjs'
export { serviceAppIdentities } from './generic-rename-identities.mjs'
// Generic rename from one origin identity to a destination identity: one deterministic mapping for paths
// and text. The engine knows no product: the origin (spec.upstreamIdentity) and its reviewed exceptions
// come from the run configuration (generic-rename.json for the upstream sync, a preset built by the
// rename core for a rename), the destination from a product identity document. sync.py merge applies it
// to the base, product and upstream trees before the three-way merge (normalize), so all three are
// compared in the destination namespace and a mapping change re-baselines the product side too.
//
// CLI (stdin JSON -> stdout JSON):
//   node generic-rename.mjs normalize   {repo, commits: {B, U, N}, selectors?: [path], store?, prefix?}
//   node generic-rename.mjs map         {files: [{path, bytes(base64)}]}
//   node generic-rename.mjs apply       {repo, commit}            (renamed tree object of a commit)
//   node generic-rename.mjs refresh-derived {repo, commit}        (integrity records only)
//   node generic-rename.mjs inventory   {repo, commit}            (what mapping would leave)
//   node generic-rename.mjs residual    {repo, commit}            (old names left in paths/text)
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { emitDiagnostic } from './tree-store.mjs'
import { incidentalWord, segments, textOf } from './generic-rename-lexer.mjs'
import {
  normalize,
  applyToCommit,
  inventory,
  residualScan,
  refreshDerivedOutputs,
  setGitBinary
} from './generic-rename-tree.mjs'

const HERE = new URL('.', import.meta.url)
const ROOT = new URL('../../../../', HERE)
const sha = (b) => createHash('sha256').update(b).digest('hex')
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

// Fixed-width format identifiers (a PNG chunk type, a NUL-terminated file signature) are byte
// positions in a file format, not words: a rename keeps the byte length and, position by position,
// the letter case (a PNG chunk name's case bits are its properties) and every non-letter byte.
export function fixedWidthShapeError(from, to) {
  if (Buffer.byteLength(from) !== Buffer.byteLength(to)) {
    return `width ${Buffer.byteLength(from)} -> ${Buffer.byteLength(to)} bytes`
  }
  for (let i = 0; i < from.length; i++) {
    const a = from[i]
    const b = to[i]
    const sameCase = (/[a-z]/.test(a) && /[a-z]/.test(b)) || (/[A-Z]/.test(a) && /[A-Z]/.test(b))
    if (!sameCase && a !== b) {
      return `byte ${i} ${JSON.stringify(a)} -> ${JSON.stringify(b)}`
    }
  }
  return null
}

const NUL_ESCAPE = /\\0(?![0-9])|\\x00|\\u0000|\\u\{0+\}|\0/
const ESCAPE = /\\(?:x([0-9A-Fa-f]{2})|u\{([0-9A-Fa-f]+)\}|u([0-9A-Fa-f]{4})|0(?![0-9])|([\s\S]))/g
// The string a single-line JavaScript literal body stands for.
const decodeLiteral = (body) =>
  body.replace(ESCAPE, (all, x, braced, u, other) =>
    x || braced || u
      ? String.fromCodePoint(Number.parseInt(x || braced || u, 16))
      : other === undefined
        ? '\0'
        : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v' }[other] ?? other)
  )
// A literal that looks like a fixed-width identifier: it holds a NUL byte (a terminated signature),
// or it is four ASCII letters in a case no word uses (PNG chunk names such as abCD).
const fixedWidthCandidate = (value) =>
  value.includes('\0') ||
  (/^[A-Za-z]{4}$/.test(value) &&
    value !== value.toLowerCase() &&
    value !== value.toUpperCase() &&
    value !== value[0].toUpperCase() + value.slice(1).toLowerCase())

/**
 * Compiles a mapper. `config`/`identity` are files (the sync's defaults); `spec`/`identityDocument` are
 * the same documents in memory (a rename core run builds one spec per origin). Optional origin fields
 * (`spec.upstreamIdentity.fields`) name an origin whose internal forms are not derived from its token.
 */
export function loadGenericRename({
  config = new URL('generic-rename.json', HERE),
  identity,
  spec: specDocument,
  identityDocument
} = {}) {
  const configBytes = specDocument
    ? Buffer.from(JSON.stringify(specDocument))
    : readFileSync(config)
  const spec = JSON.parse(configBytes)
  if (spec.schema !== 1) {
    throw new Error(`generic-rename: unsupported schema ${spec.schema}`)
  }
  const identityBytes = identityDocument
    ? Buffer.from(JSON.stringify(identityDocument))
    : readFileSync(identity ?? new URL(spec.identity, ROOT))
  const id = JSON.parse(identityBytes)
  // The git binary of the run, named by the destination's environment prefix (`<PREFIX>SYNC_GIT`).
  setGitBinary(process.env[`${id.envPrefix}SYNC_GIT`] ?? 'git')
  // The origin company's real apps (GitHub, Linear, Slack) keep their name in user-facing text: the
  // exact values the sync rules review as their identities (rules.json source/catalog identities whose
  // key is an app key) are exceptions. Upstream changing one makes the merge's identity check refuse.
  const appIdentities = serviceAppIdentities(spec)
  if (appIdentities.values.length) {
    spec.tokenExceptions = [
      ...spec.tokenExceptions,
      {
        id: 'service-app-identities',
        // A whole string literal only: a short value never shields a longer string containing it.
        pattern: `(?<=['"\`])(?:${appIdentities.values.map(escape).join('|')})(?=['"\`])`
      }
    ]
  }
  const up = spec.upstreamIdentity
  // Two targets: identifier and brand forms follow the product name (Title / lower / UPPER); names that
  // can collide with other software (command, directories, executable, scheme) come from identity fields.
  const name = id.name
  const lower = name.toLowerCase()
  const upper = id.envPrefix.replace(/_$/, '')
  if (upper !== name.toUpperCase()) {
    throw new Error('generic-rename: identity name and envPrefix disagree')
  }
  if (!/^[A-Z][a-z]+$/.test(up.name) || !/^[A-Z][a-z]+$/.test(name)) {
    throw new Error('generic-rename: product names must be one capitalized word')
  }
  const old = { title: up.name, lower: up.name.toLowerCase(), upper: up.name.toUpperCase() }

  // Explicit identity fields whose upstream shape is not the plain token (reverse-DNS ids).
  const explicit = up.appId ? [[up.appId, id.appId]] : []
  for (const [key, value] of Object.entries(up.bundleIds ?? {})) {
    if (typeof id.bundleIds?.[key] !== 'string') {
      throw new Error(`generic-rename: identity has no bundleIds.${key}`)
    }
    explicit.push([value, id.bundleIds[key]])
  }
  for (const [key, value] of Object.entries(up.mobile ?? {})) {
    if (typeof id.mobile?.[key] !== 'string') {
      throw new Error(`generic-rename: identity has no mobile.${key}`)
    }
    explicit.push([value, id.mobile[key]])
  }
  // Reviewed words that contain the token in the middle (a Markdown anchor slug that glues the token to
  // the previous word): mapped whole, as words.
  for (const adaptation of spec.formatAdaptations ?? []) {
    if (typeof adaptation.fixedWidth !== 'boolean') {
      throw new Error(
        `generic-rename: format adaptation ${adaptation.from} must declare fixedWidth`
      )
    }
    const error = adaptation.fixedWidth && fixedWidthShapeError(adaptation.from, adaptation.to)
    if (error) {
      throw new Error(
        `generic-rename: fixed-width adaptation ${adaptation.from} -> ${adaptation.to} changes its shape (${error})`
      )
    }
    explicit.push([adaptation.from, adaptation.to, adaptation.standalone])
  }
  explicit.sort((a, b) => b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1))

  // The upstream repository -> this product's: its source repository (identity publicLinks.source) for
  // code, issues and docs, and its releases repository (identity updateFeed) for release downloads and
  // the releases API (<owner>/<repo>/releases...). Other repositories named with the old token
  // (<owner>/<token>-daily, <owner>/homebrew-<token>, ...) keep their name under this product's owner.
  // Citations of single upstream items are token exceptions above. An origin without a source
  // repository (an earlier identity of this product) maps no repository or owner.
  const [upOwner] = (up.sourceRepo ?? '').split('/')
  const sourceMatch = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/.exec(
    id.publicLinks?.source ?? ''
  )
  const ownRepo = sourceMatch?.[1]
  const releasesRepo = id.updateFeed?.repo ?? ownRepo
  if (!ownRepo || !releasesRepo || releasesRepo.split('/')[0] !== ownRepo.split('/')[0]) {
    throw new Error(
      'generic-rename: identity needs publicLinks.source (a github.com repository) and an updateFeed.repo of the same owner'
    )
  }
  const [ownOwner] = ownRepo.split('/')

  const alternatives = []
  const add = (group, source) => alternatives.push({ group, source })
  spec.tokenExceptions.forEach((e, i) => add(`x${i}`, e.pattern))
  // English article before the token: "an <Token>" reads "a <Target>" when the origin starts with a vowel
  // sound and the destination does not (configuration: articleBeforeToken). Not before a token exception.
  // A whole word only (Unicode-aware: a Turkish word may end in "an"), and English text only: in another
  // locale's catalog "an" is not the article (German "An ... anpassen").
  const exceptionAhead = spec.tokenExceptions.map((e) => `(?:${e.pattern})`).join('|')
  const notException = exceptionAhead ? `(?!${exceptionAhead})` : ''
  if (spec.articleBeforeToken !== false) {
    add(
      'article',
      `(?<![\\p{L}\\p{N}_])(?<art>[Aa])n (?=[\`'"]?${notException}(?:${old.lower}|${old.title})(?:d|ds|s)?(?![a-z]))`
    )
  }
  explicit.forEach(([from, , standalone], i) =>
    add(`i${i}`, `(?<![A-Za-z0-9_.-])${escape(from)}(?![A-Za-z0-9_${standalone ? '.:/' : ''}-])`)
  )
  // Upstream's own store listings and social account: this product's listing when the identity has one,
  // otherwise this product's download page. Never another product's app.
  const downloadPage = `https://github.com/${releasesRepo}/releases`
  const channelTarget = {
    appStore: id.mobile?.appStoreId
      ? `https://apps.apple.com/app/id${id.mobile.appStoreId}`
      : downloadPage,
    googlePlay: id.mobile?.onGooglePlay
      ? `https://play.google.com/store/apps/details?id=${id.mobile.androidPackage}`
      : downloadPage,
    social: id.publicLinks.social ?? id.publicLinks.source
  }
  const channels = Object.entries(up.channelLinks ?? {})
  channels.forEach(([, pattern], i) => add(`s${i}`, pattern))
  const compounds = Object.entries(spec.reviewedCompounds?.words ?? {})
  compounds.forEach(([from], i) => add(`c${i}`, `(?<![A-Za-z0-9_])${escape(from)}(?![A-Za-z0-9_])`))
  if (up.sourceRepo) {
    add(
      'repo',
      `(?<![A-Za-z0-9_.-])${escape(upOwner)}(?<sep>\\\\?/)(?<repoName>[A-Za-z0-9_.-]*?(?<![A-Za-z])(?:${old.lower}|${old.title}|${old.upper})[A-Za-z0-9_.-]*)(?:(?=(?<releases>\\\\?/releases\\b))|)`
    )
  }
  // The upstream organization as a bare name (official plugin publisher and marketplace owner, plugin
  // keys such as <owner>.<token>-skills) is this product's organization. Not an npm scope (@<owner>/...)
  // and not owner/repo of a repository without the token: those are the upstream company's own.
  if (up.sourceRepo) {
    add('owner', `(?<![A-Za-z0-9_.@-])${escape(upOwner)}(?![A-Za-z0-9_/-])`)
  }
  if (up.serviceDomains?.length) {
    add(
      'domain',
      `(?<![A-Za-z0-9_-])(?<sub>(?:(?:\\*|[A-Za-z0-9-]+)\\.)*)(?i:${up.serviceDomains.map(escape).join('|')})(?![A-Za-z0-9_-])`
    )
  }
  // Identifier-word boundaries, decided once: only the three real case forms count. A lower-case token
  // starts after a non-letter, a capitalized token is a camel-case word start, an upper-case token sits
  // outside other capitals (so a camelCase join of two other words is not the token). On the right, the token
  // ends the word, continues in another case (camel/snake), or continues with a reviewed continuation
  // (<token>d, <token>ds, <Token>s, a reviewed native module name). Any other continuation (a new word
  // glued to the token) is NOT renamed: it stays a residual and normalize refuses until it is classified.
  const continuation = (list) =>
    list.length
      ? `(?:${[...list]
          .sort((a, b) => b.length - a.length)
          .map(escape)
          .join('|')})?`
      : ''
  const words = spec.reviewedContinuations
  // A string or URL escape right before the token is a boundary too: \\n<token>, \\b<token>,
  // \\x1b<token>, \\u001b<token>, %2F<token> (the letter ends the escape, it does not start a word).
  const ESCAPED = String.raw`(?<=\\[A-Za-z]|\\x[0-9A-Fa-f]{2}|\\u[0-9A-Fa-f]{4}|\\u\{[0-9A-Fa-f]{1,6}\}|%[0-9A-Fa-f]{2}|\x1b\[[0-9;?]*[A-Za-z])`
  // Identity-field forms of the lower-case token, before the generic identifier rule: the CLI command
  // and its dev/ide forms as bare words (also path components: bin/<command>), the URL scheme, the state
  // directory (.<token>, .<token>-remote, ...), the runtime metadata file and the executable name. The
  // origin spellings are its declared fields when it has them, otherwise derived from its token.
  const BARE = `(?:(?<![A-Za-z0-9_.@-])|${ESCAPED})`
  const END = '(?![A-Za-z0-9_.@-])'
  const fieldTargets = {
    scheme: id.urlScheme,
    state: id.stateDirectory,
    runtime: id.runtimeMetadataFile,
    exe: id.executableName,
    dev_wt: id.devWorktreeProfilesDirectory,
    dev: id.devCommand,
    ide: id.ideCommand,
    command: id.command,
    internal: id.command,
    internal_compound: id.command
  }
  const originFields = up.fields ?? {}
  const from = {
    runtime: escape(originFields.runtimeMetadataFile ?? `${old.lower}-runtime.json`),
    scheme: escape(originFields.urlScheme ?? old.lower),
    state: escape((originFields.stateDirectory ?? `.${old.lower}`).replace(/^\./, '')),
    exe: escape(originFields.executableName ?? old.title),
    devWt: escape(originFields.devWorktreeProfilesDirectory ?? `${old.lower}-dev-wt`),
    dev: escape(originFields.devCommand ?? `${old.lower}-dev`),
    ide: escape(originFields.ideCommand ?? `${old.lower}-ide`),
    command: escape(originFields.command ?? old.lower)
  }
  add('f_runtime', `${BARE}${from.runtime}${END}`)
  // Internal names another product's server would also create on this host (process scopes, PTY
  // slices, /tmp directories): the token takes the command name before these reviewed suffixes, with
  // or without a leading dot, and whatever follows the suffix (<command>_ptys_x.slice, <command>-daemon-*).
  const internalSuffixes = spec.internalNameCompounds?.suffixes ?? []
  if (internalSuffixes.length) {
    add(
      'f_internal',
      `(?<![A-Za-z0-9_])${from.command}(?=(?:${internalSuffixes.map(escape).join('|')})(?![A-Za-z0-9]))`
    )
  }
  add('f_scheme', `${BARE}${from.scheme}(?=://)`)
  // The state directory itself (.<state>, also x.<state> and .<state>/...) and its reviewed hidden
  // siblings (.<state>-remote, ...). Any other .<state>-<word> is an ordinary compound.
  const stateCompounds = spec.stateDirectoryCompounds?.words ?? []
  add(
    'f_state',
    `\\.${from.state}(?=${stateCompounds.length ? `-(?:${stateCompounds.map(escape).join('|')})(?![A-Za-z0-9_])|` : ''}(?![A-Za-z0-9_-]))`
  )
  add(
    'f_exe',
    `(?<=MacOS/)${from.exe}(?![A-Za-z0-9 ])|(?<![A-Za-z0-9_.\\- ])${from.exe}(?=\\.exe\\b)`
  )
  add('f_dev_wt', `${BARE}${from.devWt}${END}`)
  add('f_dev', `${BARE}${from.dev}${END}`)
  add('f_ide', `${BARE}${from.ide}${END}`)
  // The bare word is the command form wherever it stands alone, also across a dot: `{ <c>: x }`,
  // `engines.<c>`, `<c>.host` and `bin/<c>` must spell one name, or a member access and the object
  // key it reads would disagree. Hyphen, underscore and @ compounds (<c>-foo, <c>_id) keep the
  // identifier target; camelCase, continuations and the Title / UPPER forms keep the visible name.
  add('f_command', `(?:(?<![A-Za-z0-9_@-])|${ESCAPED})${from.command}(?![A-Za-z0-9_@-])`)
  // A command that is not the token (w<token>) is unambiguous: any compound of it no field rule above
  // matched (<command>-x, .<command>-<hash>) takes the destination command. Never when command = token.
  if (from.command !== escape(old.lower)) {
    add(
      'f_internal_compound',
      `(?:(?<![A-Za-z0-9_@])|${ESCAPED})${from.command}(?=[-_.][A-Za-z0-9])`
    )
  }
  add('lower', `(?:(?<![A-Za-z])|${ESCAPED})${old.lower}(?=${continuation(words.lower)}(?![a-z]))`)
  add('title', `(?:(?<![A-Z])|${ESCAPED})${old.title}(?=${continuation(words.title)}(?![a-z]))`)
  add('upper', `(?:(?<![A-Z])|${ESCAPED})${old.upper}(?=${continuation(words.upper)}(?![A-Z]))`)
  const pattern = new RegExp(alternatives.map((a) => `(?<${a.group}>${a.source})`).join('|'), 'gu')
  const pathExceptions = spec.pathExceptions.map((e) => ({ ...e, re: new RegExp(e.pattern, 'u') }))
  const tokenExceptions = spec.tokenExceptions.map((e) => ({
    ...e,
    re: new RegExp(e.pattern, 'gu')
  }))
  const domainTarget = id.serviceDomain

  const replace = (match, ...rest) => {
    const groups = rest.at(-1)
    for (const a of alternatives) {
      if (groups[a.group] === undefined) {
        continue
      }
      if (a.group.startsWith('x')) {
        return match
      }
      if (a.group === 'article') {
        return englishText ? `${groups.art} ` : match
      }
      if (a.group.startsWith('f_')) {
        return fieldTargets[a.group.slice(2)]
      }
      if (a.group.startsWith('s')) {
        return channelTarget[channels[Number(a.group.slice(1))][0]]
      }
      if (a.group.startsWith('c')) {
        return compounds[Number(a.group.slice(1))][1]
      }
      if (a.group.startsWith('i')) {
        return explicit[Number(a.group.slice(1))][1]
      }
      if (a.group === 'repo') {
        const [, upName] = up.sourceRepo.split('/')
        if (groups.repoName === upName) {
          // The upstream repository itself: its releases are this product's releases repository.
          const [, ownName] = (groups.releases ? releasesRepo : ownRepo).split('/')
          // The separator is kept as written: a regular expression spells it \\/.
          return `${ownOwner}${groups.sep}${ownName}`
        }
        return `${ownOwner}${groups.sep}${mapIdentifier(groups.repoName)}`
      }
      if (a.group === 'owner') {
        return ownOwner
      }
      if (a.group === 'domain') {
        return `${groups.sub}${domainTarget}`
      }
      return a.group === 'lower' ? lower : a.group === 'title' ? name : upper
    }
    throw new Error('generic-rename: unmatched alternative')
  }
  // In a translation catalog, the values at the app keys are kept exactly in every locale (key-aware,
  // so a locale's own wording or an upstream retranslation is never renamed to this product).
  const CATALOG = /(?:^|\/)i18n\/(?:locales\/)?[^/]+\.json$/u
  const catalogValue = (catalog, key) => {
    if (Object.hasOwn(catalog, key)) {
      return catalog[key]
    }
    let node = catalog
    for (const segment of key.split('.')) {
      node = node && typeof node === 'object' ? node[segment] : undefined
    }
    return node
  }
  const appSpans = (path, text) => {
    if (!path || !appIdentities.keys.length || !CATALOG.test(path)) {
      return []
    }
    let catalog
    try {
      catalog = JSON.parse(text)
    } catch {
      return []
    }
    const spans = new Set()
    for (const key of appIdentities.keys) {
      const value = catalogValue(catalog, key)
      if (typeof value === 'string' && value.includes(old.title)) {
        // The whole JSON string, quotes included: a short app value ("未安装 <Token>") never shields a
        // longer value that merely contains it.
        spans.add(JSON.stringify(value))
      }
    }
    return [...spans].sort((a, b) => b.length - a.length)
  }
  // Catalogs other than English hold other languages; source text and English catalogs are English.
  const ENGLISH_CATALOG = /(?:^|\/)en(?:[-_][\w-]+)?\.json$/u
  let englishText = true
  // Translatable text names the product through the i18n placeholder (productNameContext), so the name
  // follows the build (the dev build's own name) in every string, including strings upstream adds later:
  // every value of a translation catalog, and in source the fallback literal that follows an i18n key
  // literal (t('key', 'fallback')). The keys themselves, the app values, the named services and the
  // command spelling stay as mapped.
  const context = spec.productNameContext
  const placeholder = context?.placeholder
  const services = (context?.serviceNames ?? []).map(escape).join('|')
  const productInText = new RegExp(
    `${escape(name)}(?![\\w-]*\\.(?:app|exe)\\b)${services ? `(?! (?:${services})(?![A-Za-z0-9_]))` : ''}`,
    'gu'
  )
  const wordmark = new RegExp(`(?<![\\p{L}\\p{N}_])${escape(upper)}(?![\\p{L}\\p{N}_])`, 'gu')
  const toPlaceholder = (literal) =>
    literal.replace(productInText, placeholder).replace(wordmark, placeholder)
  const SOURCE = new RegExp(`(?:${(context?.sourceExtensions ?? []).map(escape).join('|')})$`, 'u')
  // Every JSON string in order (so a key is never misread as a value); a key is followed by a colon.
  const JSON_STRING = /"(?:[^"\\]|\\.)*"(?<colon>\s*:)?/gu
  // A fallback is the literal after an i18n key literal (t('key', 'text')), or the value of a fallback
  // property (fallback: 'text', defaultValue_one: 'text', defaults="text").
  const FALLBACK =
    /(?<key>(['"`])[\w-]+(?:\.[\w-]+)+\2\s*,|(?<![\w$.])(?:fallback|defaultValue(?:_[a-z]+)?|defaults)\s*[:=])(?<sep>\s*)(?<text>'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`)/gu
  const inContext = (path, text) => {
    if (!placeholder || !path) {
      return text
    }
    if (CATALOG.test(path)) {
      return text.replace(JSON_STRING, (...m) => (m.at(-1).colon ? m[0] : toPlaceholder(m[0])))
    }
    if (SOURCE.test(path)) {
      return text.replace(FALLBACK, (...m) => {
        const g = m.at(-1)
        return `${g.key}${g.sep}${toPlaceholder(g.text)}`
      })
    }
    return text
  }
  const mapText = (text, path) => {
    englishText = !path || !CATALOG.test(path) || ENGLISH_CATALOG.test(path)
    const spans = appSpans(path, text)
    if (!spans.length) {
      return inContext(path, text.replace(pattern, replace))
    }
    let protectedText = text
    const holders = spans.map((span, i) => [`\u0001${i}\u0001`, span])
    for (const [holder, span] of holders) {
      protectedText = protectedText.split(span).join(holder)
    }
    let out = inContext(path, protectedText.replace(pattern, replace))
    for (const [holder, span] of holders) {
      out = out.split(holder).join(span)
    }
    return out
  }
  // Identifier forms only (repository and package names): the product name, never a command target.
  const identifierPattern = new RegExp(
    `(?<![A-Za-z])${old.lower}|(?<![A-Z])${old.title}|(?<![A-Z])${old.upper}`,
    'g'
  )
  const mapIdentifier = (text) =>
    text.replace(identifierPattern, (m) =>
      m === old.lower ? lower : m === old.title ? name : upper
    )
  // A path exception either keeps a file byte-identical, or (mode "literals") keeps only what the file
  // says about the other product: string, template-text and regex literal contents and comments. Its code
  // (identifiers) and relative module specifiers follow the rename, so it stays wired to renamed modules.
  // An exception also keeps the file's whole path, unless it says "paths": "directory": then only the
  // file name is kept and its directories follow the rename, so the file stays beside its siblings.
  const pathException = (path) => pathExceptions.find((e) => !e.mode && e.re.test(path))?.id ?? null
  const literalException = (path) =>
    pathExceptions.find((e) => e.mode === 'literals' && e.re.test(path))?.id ?? null
  const keptPath = (path) =>
    pathExceptions.find((e) => e.paths !== 'directory' && e.re.test(path))?.id ?? null
  const splitName = (path) => {
    const slash = path.lastIndexOf('/')
    return [path.slice(0, slash + 1), path.slice(slash + 1)]
  }
  const mapPath = (path) => {
    if (keptPath(path)) {
      return path
    }
    if (pathException(path)) {
      const [directory, name] = splitName(path)
      return `${directory && mapText(directory)}${name}`
    }
    return mapText(path)
  }
  // The part of a path that must carry no old name: none when kept whole, the directories when only
  // the file name is kept, the whole path otherwise.
  const renamablePath = (path) =>
    keptPath(path) ? '' : pathException(path) ? splitName(path)[0] : path
  const mapCode = (text) =>
    segments(text)
      .map((seg) => (seg.kind === 'literal' ? seg.text : mapText(seg.text)))
      .join('')

  const mapBytes = (path, bytes) => {
    if (pathException(path)) {
      return { bytes, changed: false, kind: 'excepted' }
    }
    // Text only when the whole content is NUL-free valid UTF-8 and the extension is
    // not a known binary format; everything else is opaque and kept byte-identical (same blob hash).
    const text = textOf(path, bytes)
    if (text === null) {
      return { bytes, changed: false, kind: 'opaque' }
    }
    const mapped = literalException(path) ? mapCode(text) : mapText(text, path)
    if (mapped === text) {
      return { bytes, changed: false, kind: 'utf8' }
    }
    return { bytes: Buffer.from(mapped, 'utf8'), changed: true, kind: 'utf8' }
  }

  // Residuals are found INDEPENDENTLY of the mapping regex: every case-insensitive occurrence of the old
  // token in the output, minus exception spans and minus whole words on the reviewed incidental list
  // (camelCase joins of other words). A token the mapper failed to see (escape-adjacent,
  // unreviewed compound) is therefore always reported.
  const incidental = new Set(spec.incidentalWords?.words ?? [])
  const tokenRe = new RegExp(escape(old.lower), 'gi')
  const residuals = (text, path) => {
    const kept = []
    let rest = text
    for (const span of appSpans(path, text)) {
      rest = rest.split(span).join(' '.repeat(span.length))
      kept.push('service-app-identities')
    }
    for (const e of tokenExceptions) {
      rest = rest.replace(e.re, (m) => {
        kept.push(e.id)
        return ' '.repeat(m.length)
      })
    }
    const found = []
    for (const m of rest.matchAll(tokenRe)) {
      // A match spanning a lower-to-upper word boundary is not one lexical token.
      // Keep unusual casing within a single word reportable; only discard actual joins.
      if (/[a-z][A-Z]/.test(m[0])) {
        continue
      }
      let a = m.index
      let b = m.index + m[0].length
      while (a > 0 && /[A-Za-z0-9_]/.test(rest[a - 1])) {
        a--
      }
      while (b < rest.length && /[A-Za-z0-9_]/.test(rest[b])) {
        b++
      }
      if (incidentalWord(incidental, rest.slice(a, b), m.index - a, m.index - a + m[0].length)) {
        continue
      }
      const start = Math.max(0, m.index - 24)
      found.push({
        index: m.index,
        word: rest.slice(a, b),
        context: text.slice(start, m.index + m[0].length + 24)
      })
    }
    return { found, kept }
  }

  // The configuration and the engine digests are kept apart (resolution records pin each one), and
  // `version` combines them exactly as before.
  const versionParts = {
    schema: spec.schema,
    config: sha(configBytes),
    identity: sha(identityBytes),
    serviceAppIdentities: sha(appIdentities.values.join('\0')),
    productNameContext: sha(JSON.stringify(spec.productNameContext ?? null)),
    engine: sha(
      Buffer.concat(
        [
          'generic-rename.mjs',
          'generic-rename-lexer.mjs',
          'generic-rename-tree.mjs',
          'generic-rename-identities.mjs',
          'generic-rename-path-plan.mjs',
          'generated-artifacts.mjs',
          'generated-artifacts.json',
          'bundled-plugin-hashes.mjs',
          'bundled-skill-hashes.mjs',
          'lockfile-content-hashes.mjs',
          'generic-rename-scan.mjs',
          'tree-store.mjs',
          'git-process.mjs',
          'merge-limits.json',
          'tree-entries.mjs'
        ].map((f) => readFileSync(new URL(f, HERE)))
      )
    )
  }
  const version = sha(JSON.stringify(versionParts))
  const { engine: engineHash, ...configParts } = versionParts
  const configHash = sha(JSON.stringify(configParts))
  // Every string literal of `text` that looks like a fixed-width identifier and that the mapping
  // renames must keep its shape (fixedWidthShapeError); each one that does not is returned. A
  // converter fails on any: a reviewed formatAdaptations entry with fixedWidth gives the right name.
  function fixedWidthViolations(text, path) {
    const out = []
    // From every quote, the shortest one-line literal it opens (overlapping, so a quote inside a
    // comment or another literal cannot hide a signature). Fixed-width identifiers are short: longer
    // spans and template substitutions are code, not identifiers.
    for (const m of text.matchAll(/(?=((['"`])((?:\\[^\n]|(?!\2)[^\\\n]){1,64})\2))/g)) {
      const [, literal, quote, body] = m
      if (body.includes('${')) {
        continue
      }
      if (!NUL_ESCAPE.test(body) && !fixedWidthCandidate(body)) {
        continue
      }
      const before = decodeLiteral(body)
      if (!fixedWidthCandidate(before)) {
        continue
      }
      const mapped = mapText(literal, path)
      if (mapped === literal) {
        continue
      }
      const after =
        mapped.startsWith(quote) && mapped.endsWith(quote)
          ? decodeLiteral(mapped.slice(1, -1))
          : null
      const error = after === null ? 'quotes changed' : fixedWidthShapeError(before, after)
      if (error) {
        out.push({ index: m.index, literal, mapped, error })
      }
    }
    return out
  }

  return {
    version,
    configHash,
    engineHash,
    old,
    // The origin token as an identifier word in its three case forms (residual and external checks).
    tokenPattern: new RegExp(
      `(?<![A-Za-z])${old.lower}|(?<![A-Z])${old.title}|(?<![A-Z])${old.upper}`
    ),
    originServiceDomains: (up.serviceDomains ?? []).map((d) => d.toLowerCase()),
    fixedWidthViolations,
    mapText,
    mapCode,
    mapPath,
    mapBytes,
    pathException,
    literalException,
    keptPath,
    renamablePath,
    residuals,
    spec,
    identity: id
  }
}

export { segments, textOf } from './generic-rename-lexer.mjs'
export {
  externalCandidates,
  producedNames,
  planPaths,
  normalize,
  applyToCommit,
  inventory,
  residualScan
} from './generic-rename-tree.mjs'

export function runGenericCommand(mapper, command, request) {
  let out
  if (command === 'normalize') {
    out = normalize(mapper, request.repo, request.commits, request.selectors ?? [], {
      write: request.write !== false,
      store: request.store,
      prefix: request.prefix ?? ''
    })
  } else if (command === 'version') {
    // The mapper's digests: configuration and engine apart (resolution records pin each one).
    out = { version: mapper.version, configHash: mapper.configHash, engineHash: mapper.engineHash }
  } else if (command === 'map') {
    out = {
      version: mapper.version,
      files: request.files.map((f) => ({
        path: mapper.mapPath(f.path),
        bytes: mapper.mapBytes(f.path, Buffer.from(f.bytes, 'base64')).bytes.toString('base64')
      }))
    }
  } else if (command === 'apply') {
    out = applyToCommit(mapper, request.repo, request.commit)
  } else if (command === 'refresh-derived') {
    out = refreshDerivedOutputs(request.repo, request.commit)
  } else if (command === 'inventory') {
    out = inventory(mapper, request.repo, request.commit)
  } else if (command === 'residual') {
    out = residualScan(mapper, request.repo, request.commit, { store: request.store })
  } else {
    throw new Error(
      'usage: generic-rename.mjs normalize|version|map|apply|refresh-derived|inventory|residual < request.json'
    )
  }
  return out
}

if (
  process.argv[1] &&
  new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname
) {
  try {
    const command = process.argv[2]
    const request = JSON.parse(readFileSync(0, 'utf8'))
    const mapper = loadGenericRename(request.mapping)
    const out = runGenericCommand(mapper, command, request)
    process.stdout.write(JSON.stringify(out))
    if (out.status === 'refused') {
      process.exitCode = 3
    }
  } catch (error) {
    if (!error.diagnosticFile) {
      throw error
    }
    emitDiagnostic(error)
    process.exitCode = 1
  }
}
