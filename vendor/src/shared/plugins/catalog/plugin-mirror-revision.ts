import { parse, satisfies } from 'semver'

export function pluginMirrorRevisionBase(version: string): string | null {
  const parsed = parse(version)
  if (
    !parsed ||
    parsed.prerelease.length !== 2 ||
    parsed.prerelease[0] !== 'unity' ||
    !/^(0|[1-9]\d*)$/.test(String(parsed.prerelease[1]))
  ) {
    return null
  }
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`
}

export function satisfiesPluginRequiredVersion(version: string, range: string): boolean {
  if (satisfies(version, range)) {
    return true
  }
  const base = pluginMirrorRevisionBase(version)
  // Team evaluation has the version string, not the mirror's upstream provenance.
  return base !== null && satisfies(base, range)
}
