import type {
  NoteFileType,
  SearchResponse,
  QuickSearchResponse,
  SearchStats,
  SearchReason,
  AddReasonInput
} from '@memry/contracts/search-api'
import { getI18n } from 'react-i18next'
import { commands, type SearchQueryInput } from '../../../generated/bindings'
import { createLogger } from '../lib/logger'

const log = createLogger('SearchService')

/** `search:rebuild-index`'s answer (`search-handlers.ts:171`). */
export type RebuildIndexResponse = { started: true } | { started: false; error: string }

/**
 * The palette's search over the `search_*` commands (#3540). The commands answer the contract
 * shapes; the bindings type `fileType` and `itemType` as strings and the scores as nullable, so
 * each answer is narrowed to its contract type here.
 */
export const searchService = {
  async query(params: SearchQueryInput): Promise<SearchResponse> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the command answers the contract's SearchResponse
    return (await commands.searchQuery(params)) as SearchResponse
  },

  async quick(text: string, noteFileTypes?: NoteFileType[]): Promise<QuickSearchResponse> {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the command answers the contract's QuickSearchResponse
    return (await commands.searchQuick(text, noteFileTypes ?? null)) as QuickSearchResponse
  },

  getStats(): Promise<SearchStats> {
    return commands.searchGetStats()
  },

  getReasons(): Promise<SearchReason[]> {
    return commands.searchGetReasons()
  },

  addReason(params: AddReasonInput): Promise<SearchReason> {
    return commands.searchAddReason(params)
  },

  async clearReasons(): Promise<{ cleared: true }> {
    await commands.searchClearReasons()
    return { cleared: true }
  },

  /** Every tag of the notes, tasks and captures, sorted. */
  getAllTags(): Promise<string[]> {
    return commands.searchGetAllTags()
  },

  /**
   * Measures every note again, as Electron's rebuild of the search index does: the index the
   * search reads is the note index's. Answers once the rebuild started, without Electron's
   * counts, which are known only when it ends; progress goes out as the vault's reindex events.
   */
  async rebuildIndex(): Promise<RebuildIndexResponse> {
    try {
      await commands.vaultReindex()
      return { started: true }
    } catch (error) {
      log.error('search rebuild did not start', error)
      return { started: false, error: getI18n().t('errors:search.rebuildFailed') }
    }
  }
}

export function stripMarkTags(text: string): string {
  return text.replace(/<\/?mark>/gi, '')
}

const MAX_HIGHLIGHT_PATTERN_CACHE = 32
const highlightPatternCache = new Map<string, RegExp>()

function getHighlightPattern(trimmedQuery: string): RegExp | null {
  const cached = highlightPatternCache.get(trimmedQuery)
  if (cached) return cached

  const rawTerms = trimmedQuery.split(/\s+/)
  const seen = new Set<string>()
  const escapedTerms: string[] = []
  for (const term of rawTerms) {
    if (!term || seen.has(term)) continue
    seen.add(term)
    escapedTerms.push(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  }

  if (escapedTerms.length === 0) return null

  const pattern = new RegExp(`(${escapedTerms.join('|')})`, 'gi')
  if (highlightPatternCache.size >= MAX_HIGHLIGHT_PATTERN_CACHE) {
    const oldestKey = highlightPatternCache.keys().next().value
    if (oldestKey !== undefined) {
      highlightPatternCache.delete(oldestKey)
    }
  }
  highlightPatternCache.set(trimmedQuery, pattern)
  return pattern
}

export function highlightTerms(
  text: string,
  query: string
): Array<{ text: string; highlight: boolean }> {
  const trimmed = query.trim()
  if (!trimmed) return [{ text, highlight: false }]

  const pattern = getHighlightPattern(trimmed)
  if (!pattern) return [{ text, highlight: false }]

  // Every term is non-empty and escaped, so capturing `split` places non-matches
  // at even indices and matched terms at odd indices with no empty captures.
  const parts = text.split(pattern)
  const segments: Array<{ text: string; highlight: boolean }> = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.length > 0) {
      segments.push({ text: part, highlight: (i & 1) === 1 })
    }
  }
  return segments
}
