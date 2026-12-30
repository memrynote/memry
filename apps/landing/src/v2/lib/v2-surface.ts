export interface ViteManifestEntry {
  readonly file: string
  readonly css?: readonly string[]
  readonly imports?: readonly string[]
}

export type ViteManifest = Readonly<Record<string, ViteManifestEntry>>

export const V2_THEME_STORAGE_KEY = 'memry-v2-theme'

/**
 * Collect stylesheets reachable from a dynamically imported chunk that are not
 * already linked by `index.html`.
 */
export function collectManifestStylesheets(manifest: ViteManifest, entryKey: string): string[] {
  const entryCss = new Set(manifest['index.html']?.css ?? [])
  const seen = new Set<string>()
  const stylesheets = new Set<string>()

  const walk = (key: string) => {
    if (seen.has(key)) return
    seen.add(key)
    const entry = manifest[key]
    if (!entry) return

    for (const cssFile of entry.css ?? []) {
      if (!entryCss.has(cssFile)) {
        stylesheets.add(cssFile)
      }
    }

    for (const importedKey of entry.imports ?? []) {
      walk(importedKey)
    }
  }

  walk(entryKey)
  return [...stylesheets]
}
