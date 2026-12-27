import { useState, useEffect, useRef, useCallback } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import type {
  SearchResponse,
  SearchResultGroup,
  ContentType,
  SearchReason,
  DateRange
} from '@memry/contracts/search-api'
import { searchService } from '@/services/search-service'
import {
  pdfHighlightsService,
  type PdfHighlightSearchHitView
} from '@/services/pdf-highlights-service'
import { createLogger } from '@/lib/logger'

const log = createLogger('Hook:Search')

const DEBOUNCE_MS = 150
const MAX_QUERY_LENGTH = 500

interface UseSearchState {
  query: string
  results: SearchResultGroup[]
  pdfHighlights: PdfHighlightSearchHitView[]
  totalCount: number
  queryTimeMs: number
  loading: boolean
  error: string | null
}

export interface UseSearchFilters {
  types: ContentType[]
  tags: string[]
  dateRange: DateRange | null
}

interface UseSearchReturn {
  query: string
  setQuery: (q: string) => void
  results: SearchResultGroup[]
  pdfHighlights: PdfHighlightSearchHitView[]
  totalCount: number
  queryTimeMs: number
  loading: boolean
  error: string | null
  filters: UseSearchFilters
  setFilters: (f: UseSearchFilters) => void
  reasons: SearchReason[]
  loadReasons: () => void
  clearReasons: () => void
  reset: () => void
}

const INITIAL_FILTERS: UseSearchFilters = { types: [], tags: [], dateRange: null }

export function useSearch(): UseSearchReturn {
  const { t } = useT('common')
  const [state, setState] = useState<UseSearchState>({
    query: '',
    results: [],
    pdfHighlights: [],
    totalCount: 0,
    queryTimeMs: 0,
    loading: false,
    error: null
  })
  const [filters, setFilters] = useState<UseSearchFilters>(INITIAL_FILTERS)
  const [reasons, setReasons] = useState<SearchReason[]>([])
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortRef = useRef(0)

  const setQuery = useCallback((q: string) => {
    const clamped = q.length > MAX_QUERY_LENGTH ? q.slice(0, MAX_QUERY_LENGTH) : q
    setState((prev) => ({ ...prev, query: clamped, error: null }))
  }, [])

  const loadReasons = useCallback(() => {
    searchService
      .getReasons()
      .then(setReasons)
      .catch((err: unknown) => log.error('Failed to load search reasons', err))
  }, [])

  const clearReasons = useCallback(() => {
    searchService
      .clearReasons()
      .then(() => setReasons([]))
      .catch((err: unknown) => {
        log.error('Failed to clear search reasons', err)
        toast.error(t('toast.actionFailed'))
      })
  }, [t])

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current)

    const trimmed = state.query.trim()
    if (!trimmed) {
      // oxlint-disable-next-line react/set-state-in-effect -- effect syncs with an external system (IPC fetch/subscription); state set is the result of that sync
      setState((prev) => ({
        ...prev,
        results: [],
        pdfHighlights: [],
        totalCount: 0,
        queryTimeMs: 0,
        loading: false,
        error: null
      }))
      return undefined
    }

    setState((prev) => ({ ...prev, loading: true }))
    const requestId = ++abortRef.current
    const includePdfHighlights =
      (filters.types.length === 0 || filters.types.includes('note')) &&
      filters.tags.length === 0 &&
      filters.dateRange === null

    timerRef.current = setTimeout(() => {
      void (async () => {
        try {
          const [response, pdfHighlights]: [SearchResponse, PdfHighlightSearchHitView[]] =
            await Promise.all([
              searchService.query({
                text: trimmed,
                types: filters.types,
                tags: filters.tags,
                dateRange: filters.dateRange,
                projectId: null,
                folderPath: null,
                limit: 10,
                offset: 0
              }),
              includePdfHighlights
                ? pdfHighlightsService.search(trimmed, 8).catch(() => [])
                : Promise.resolve([])
            ])

          if (abortRef.current !== requestId) return

          setState((prev) => ({
            ...prev,
            results: response.groups,
            pdfHighlights,
            totalCount: response.totalCount + pdfHighlights.length,
            queryTimeMs: response.queryTimeMs,
            loading: false,
            error: null
          }))
        } catch (err) {
          if (abortRef.current !== requestId) return
          setState((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : 'Search failed'
          }))
        }
      })()
    }, DEBOUNCE_MS)

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [state.query, filters.types, filters.tags, filters.dateRange])

  const reset = useCallback(() => {
    abortRef.current++
    if (timerRef.current) clearTimeout(timerRef.current)
    setState({
      query: '',
      results: [],
      pdfHighlights: [],
      totalCount: 0,
      queryTimeMs: 0,
      loading: false,
      error: null
    })
    setFilters(INITIAL_FILTERS)
  }, [])

  return {
    query: state.query,
    setQuery,
    results: state.results,
    pdfHighlights: state.pdfHighlights,
    totalCount: state.totalCount,
    queryTimeMs: state.queryTimeMs,
    loading: state.loading,
    error: state.error,
    filters,
    setFilters,
    reasons,
    loadReasons,
    clearReasons,
    reset
  }
}
