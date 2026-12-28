import { useEffect, useMemo, useRef, useState } from 'react'
import type { SearchResultItem } from '@memry/contracts/search-api'
import { createLogger } from '@/lib/logger'
import { loadBodyMarkdown } from './search-bodies'
import { resultValue } from './search-result-item'
import { findOccurrences, type Occurrences } from './search-text'

const log = createLogger('SearchOccurrences')
/** Typing and arrowing should not fire a body read per intermediate state. */
const LOAD_DELAY_MS = 80
const MAX_CACHED_BODIES = 64

const NONE: Occurrences = { lines: [], hits: [] }

const keyOf = (item: SearchResultItem): string => `${resultValue(item)}@${item.modifiedAt}`

/**
 * Occurrences of the query in each result's body, read from the local vault.
 * A result missing from the map has not loaded yet, and one with no hits is
 * shown as a plain row. Only phrase hits count: that is the unit the find bar
 * will jump between once the note opens.
 */
export function useOccurrences(
  items: SearchResultItem[],
  query: string
): ReadonlyMap<string, Occurrences> {
  const needle = query.trim()
  const cache = useRef({ needle: '', byKey: new Map<string, Occurrences>() })
  const bodyCache = useRef(new Map<string, string | null>())
  const [version, rerender] = useState(0)

  if (cache.current.needle !== needle) cache.current = { needle, byKey: new Map() }

  // Re-evaluate already-loaded bodies synchronously when refining a query,
  // avoiding redundant IPC reads for notes whose modifiedAt has not changed.
  if (needle) {
    for (const item of items) {
      const key = keyOf(item)
      if (!cache.current.byKey.has(key) && bodyCache.current.has(key)) {
        const markdown = bodyCache.current.get(key)
        cache.current.byKey.set(key, markdown ? findOccurrences(markdown, needle) : NONE)
      }
    }
  }

  const missing = items.filter((item) => !cache.current.byKey.has(keyOf(item)))
  const missingToken = missing.map(keyOf).join('|')

  useEffect(() => {
    if (!needle || missing.length === 0) return undefined
    let cancelled = false
    const target = cache.current
    const bodies = bodyCache.current
    const timer = setTimeout(() => {
      void Promise.all(
        missing.map(async (item) => {
          const key = keyOf(item)
          let markdown: string | null
          if (bodies.has(key)) {
            markdown = bodies.get(key) ?? null
          } else {
            let failed = false
            markdown = await loadBodyMarkdown(item).catch((err: unknown) => {
              failed = true
              log.warn('Failed to read a note body for search matches', { id: item.id, err })
              return null
            })
            if (!failed) {
              if (bodies.size >= MAX_CACHED_BODIES) {
                const oldest = bodies.keys().next().value
                if (oldest !== undefined) bodies.delete(oldest)
              }
              bodies.set(key, markdown)
            }
          }
          target.byKey.set(key, markdown ? findOccurrences(markdown, needle) : NONE)
        })
      ).then(() => {
        if (!cancelled && cache.current === target) rerender((n) => n + 1)
      })
    }, LOAD_DELAY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // `missing` is derived from `missingToken`; listing it would re-arm the timer on every render.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [missingToken, needle])

  const itemsToken = items.map(keyOf).join('|')
  return useMemo(() => {
    const found = new Map<string, Occurrences>()
    for (const item of items) {
      const entry = cache.current.byKey.get(keyOf(item))
      if (entry && entry.hits.length > 0) found.set(resultValue(item), entry)
    }
    return found
    // `items` is derived from `itemsToken`; `version` marks a finished load.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [itemsToken, needle, version])
}
