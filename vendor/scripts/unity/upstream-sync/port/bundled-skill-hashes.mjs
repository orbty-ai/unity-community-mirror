import { createRequire } from 'node:module'

export function refreshBundledSkillHashes(tree, read) {
  const manifestPath = 'resources/skills/current-manifest.json'
  if (!tree[manifestPath]) {
    return []
  }
  const {
    describeFile,
    normalizeText,
    packageDigest,
    renderBundledSources,
    sortManifestFiles,
    withDigests
  } = createRequire(import.meta.url)(
    '../../../../config/scripts/skills/bundle-generation/skill-manifest-content.mjs'
  )
  const manifest = JSON.parse(read(tree[manifestPath][2]))
  if (manifest.schemaVersion !== 3 || !Array.isArray(manifest.skills)) {
    throw new Error('generic-rename: unsupported skill manifest')
  }
  const additions = []
  for (const skill of manifest.skills) {
    const prefix = `${skill.sourcePath}/`
    const files = []
    for (const [path, [mode, kind, oid]] of Object.entries(tree)) {
      if (!path.startsWith(prefix)) {
        continue
      }
      if (mode !== '100644' || kind !== 'blob') {
        throw new Error(`generic-rename: invalid skill file ${path}`)
      }
      files.push(describeFile(path.slice(prefix.length), read(oid), false))
    }
    skill.files = sortManifestFiles(files)
    const main = skill.files.find((file) => file.path === 'SKILL.md')
    if (!main || main.textNormalizedSha256 === null) {
      throw new Error(`generic-rename: missing skill source ${skill.sourcePath}`)
    }
    skill.packageDigest = packageDigest(skill.files)
    additions.push([skill.name, [main.textNormalizedSha256]])
  }
  const ledgerPath = 'resources/skills/released-digests.json'
  const ledger = tree[ledgerPath]
    ? withDigests(JSON.parse(read(tree[ledgerPath][2])), additions)
    : null
  const outputs = [
    { path: manifestPath, bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) }
  ]
  if (ledger) {
    outputs.push({ path: ledgerPath, bytes: Buffer.from(`${JSON.stringify(ledger, null, 2)}\n`) })
  }
  const sourcesPath = 'src/main/skills/bundled-skill-install/bundled-skill-sources.ts'
  const aliasesPath = 'src/shared/skills/bundled/bundled-skill-renames.json'
  if (ledger && tree[sourcesPath]) {
    const aliases = tree[aliasesPath] ? JSON.parse(read(tree[aliasesPath][2])) : {}
    const sources = manifest.skills.map((skill) => ({
      name: skill.name,
      text: normalizeText(read(tree[`${skill.sourcePath}/SKILL.md`][2])).toString('utf8'),
      ...(aliases[skill.name] ? { aliases: aliases[skill.name] } : {}),
      releasedDigests: [
        ...new Set(
          [skill.name, ...(aliases[skill.name] ?? [])].flatMap((name) => ledger.skills[name] ?? [])
        )
      ].sort()
    }))
    outputs.push({ path: sourcesPath, bytes: Buffer.from(renderBundledSources(sources)) })
  }
  return outputs.filter(({ path, bytes }) => !bytes.equals(read(tree[path][2])))
}
