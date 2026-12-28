import { useState, useEffect, useMemo } from 'react'
import type { IconSvgElement } from '@hugeicons/react'
import { loadAllIcons } from '@/lib/hugeicon-renderer'
import { createLogger } from '@/lib/logger'

const logger = createLogger('HugeIconPicker')

export interface IconEntry {
  name: string
  data: IconSvgElement
}

interface IndexedIconEntry extends IconEntry {
  searchText: string
}

let catalogCache: IndexedIconEntry[] | null = null
let catalogPromise: Promise<IndexedIconEntry[]> | null = null

function splitCamelCase(str: string): string {
  return str
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/(\d+)/g, ' $1 ')
    .replace(/Icon$/, '')
    .toLowerCase()
    .trim()
}

function buildCatalog(mod: Record<string, unknown>): IndexedIconEntry[] {
  const entries: IndexedIconEntry[] = []
  for (const key of Object.keys(mod)) {
    if (key.endsWith('Icon') && key[0] === key[0].toUpperCase()) {
      entries.push({
        name: key,
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- hugeicons module exports are untyped icon arrays keyed by name; the filter above keeps the icon exports
        data: mod[key] as IconSvgElement,
        searchText: splitCamelCase(key)
      })
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  return entries
}

function loadIconCatalog(): Promise<IndexedIconEntry[]> {
  if (catalogCache !== null) return Promise.resolve(catalogCache)
  if (!catalogPromise) {
    catalogPromise = loadAllIcons()
      .then((mod) => {
        const entries = buildCatalog(mod)
        catalogCache = entries
        catalogPromise = null
        return entries
      })
      .catch((err: unknown) => {
        catalogPromise = null
        throw err
      })
  }
  return catalogPromise
}

export function useHugeIconPicker(): {
  icons: IconEntry[]
  search: string
  setSearch: (s: string) => void
  isLoading: boolean
} {
  const [allIcons, setAllIcons] = useState<IndexedIconEntry[]>(() => catalogCache ?? [])
  const [search, setSearch] = useState('')
  const [isLoading, setIsLoading] = useState(() => catalogCache === null)

  useEffect(() => {
    if (!isLoading) return undefined

    let cancelled = false

    void loadIconCatalog()
      .then((entries) => {
        if (cancelled) return
        setAllIcons(entries)
        setIsLoading(false)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        logger.error('Failed to load HugeIcon catalog', err)
        setIsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [isLoading])

  const icons = useMemo(() => {
    if (!search.trim()) return allIcons
    const q = search.toLowerCase()
    return allIcons.filter((entry) => entry.searchText.includes(q))
  }, [allIcons, search])

  return { icons, search, setSearch, isLoading }
}
