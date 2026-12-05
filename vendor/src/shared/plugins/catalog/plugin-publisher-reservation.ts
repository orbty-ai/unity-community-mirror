// Why import-free: the community directory's indexer can vendor this file verbatim, so
// validate:plugin, install and the indexer reserve exactly the same names.

/** Publishers only Unity's official catalog may use, plus every name starting with the product's name or command. */
export const RESERVED_PLUGIN_PUBLISHERS: readonly string[] = [
  'orbty-ai',
  'official',
  'anthropic',
  'openai',
  'github'
]
// Both spellings the product goes by: its name (unity-team, unity) and its command (weunity).
export const RESERVED_PLUGIN_PUBLISHER_PREFIXES: readonly string[] = ['unity', 'weunity']

export function isReservedPluginPublisher(publisher: string): boolean {
  const name = publisher.toLowerCase()
  return (
    RESERVED_PLUGIN_PUBLISHER_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    RESERVED_PLUGIN_PUBLISHERS.includes(name)
  )
}
