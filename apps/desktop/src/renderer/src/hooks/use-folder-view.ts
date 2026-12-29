import { folderViewService } from '@/services/folder-view-service'
import { foldTag } from '@memry/shared/tag-fold'
import { getI18n } from 'react-i18next'
/**
 * Folder View Hook
 *
 * Data fetching and state management for folder view (Bases-like database view).
 * Handles view configuration, note listing with properties, and column management.
 *
 * Uses TanStack Query for caching - data persists across tab switches for instant loading.
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import {
  useQuery,
  useInfiniteQuery,
  useQueryClient,
  type InfiniteData
} from '@tanstack/react-query'
import { createLogger } from '@/lib/logger'
import { toast } from 'sonner'

import { DEFAULT_COLUMNS, BUILT_IN_COLUMNS, scopeKey } from '@memry/contracts/folder-view-api'
import type {
  FilterExpression,
  SummaryConfig,
  GroupByConfig,
  ViewScope,
  ViewConfig as ContractViewConfig
} from '@memry/contracts/folder-view-api'
import type { HeaderTagEdit } from '@memry/contracts/notes-api'
import { compileFilter } from '@/lib/filter-evaluator'
import { getColumnLabel } from '@/lib/contract-display-names'
import { propertiesService } from '@/services/properties-service'
import { notesService, onTagsChanged } from '@/services/notes-service'
import { onTagNotesChanged } from '@/services/tags-service'
import { subscribeToEvents } from '@/services/tauri-event'
import { rereadQueries } from './use-notes-query'

const log = createLogger('Hook:FolderView')

/**
 * Maximum page size accepted by `folder_view_list` (`memry_desktop::folder_view::MAX_ROWS`).
 * Used when a view requires all rows (filter, search, groupBy, summaries, chart, formula sort)
 * so the remaining pages load in large chunks outside React and commit once.
 */
export const FOLDER_VIEW_BULK_PAGE_SIZE = 1000

// ============================================================================
// Types (mirrored from preload for renderer use)
// ============================================================================

export interface ColumnConfig {
  id: string
  width?: number
  displayName?: string
  showSummary?: boolean
}

export interface ViewConfig {
  name: string
  type: 'table' | 'grid' | 'list'
  default?: boolean
  columns?: ColumnConfig[]
  filters?: unknown // Allow unknown for API compatibility
  order?: Array<{ property: string; direction: 'asc' | 'desc' }>
  groupBy?: unknown // Allow unknown for API compatibility
  limit?: number
  showSummaries?: boolean
  columnBorders?: boolean
}

export interface NoteWithProperties {
  id: string
  path: string
  title: string
  emoji: string | null
  iconColor?: string | null
  folder: string
  tags: string[]
  created: string
  modified: string
  wordCount: number
  properties: Record<string, unknown>
  /** Row kind. Absent means 'note' — folder views only ever contain notes. */
  kind?: 'note' | 'task' | 'inbox'
  /**
   * What the row's file actually is. Only markdown carries frontmatter, so the
   * tag and property cells stay read-only for anything else (#2073).
   * Absent means 'markdown'.
   */
  fileType?: 'markdown' | 'pdf' | 'image' | 'audio' | 'video'
}

/** One note's icon/color write. `emoji: null` removes the icon and its color. */
export interface NoteIconChange {
  noteId: string
  emoji?: string | null
  iconColor?: string | null
}

export interface AvailableProperty {
  name: string
  type: string
  usageCount: number
}

// Default view configuration
const DEFAULT_VIEW: ViewConfig = {
  name: 'Default',
  type: 'table',
  default: true,
  columns: DEFAULT_COLUMNS.map(({ id }) => ({ id })),
  order: [{ property: 'title', direction: 'asc' }]
}

// ============================================================================
// Query Keys
// ============================================================================

export const folderViewKeys = {
  all: ['folder-view'] as const,
  folderExists: (scope: ViewScope) => [...folderViewKeys.all, 'exists', scopeKey(scope)] as const,
  views: (scope: ViewScope) => [...folderViewKeys.all, 'views', scopeKey(scope)] as const,
  availableProperties: (scope: ViewScope) =>
    [...folderViewKeys.all, 'available-properties', scopeKey(scope)] as const,
  // Stable notes key - does NOT include propertyIds to avoid refetch on column change
  notes: (scope: ViewScope) => [...folderViewKeys.all, 'notes', scopeKey(scope)] as const
}

/**
 * Resolves a saved view NAME against the folder's current views.
 *
 * Callers persist the name rather than the index on purpose: indices shift the
 * moment a view is added, deleted or reordered in `.folder.md` — possibly by
 * another device, or by hand — and a stale index silently lands on someone
 * else's view. A stale name simply fails to match, and the folder's own
 * `defaultIndex` takes over. An out-of-range `defaultIndex` (a `.folder.md`
 * edited down to fewer views) falls back to the first view rather than to
 * `null`, which would render an empty table with no way back.
 */
export function resolveViewIndex(
  views: readonly { name: string }[],
  storedName: string | null | undefined,
  defaultIndex: number
): number {
  const fallback = defaultIndex >= 0 && defaultIndex < views.length ? defaultIndex : 0
  if (typeof storedName !== 'string') return fallback
  const named = views.findIndex((view) => view.name === storedName)
  return named >= 0 ? named : fallback
}

// ============================================================================
// Types
// ============================================================================

interface UseFolderViewOptions {
  /** What this view is scoped to — a folder directory or a tag. */
  scope: ViewScope
  /** Initial page size */
  pageSize?: number
  /** Saved view name to activate on load, preferred over the folder default (e.g. Home widget config). */
  initialViewName?: string
  extraFilter?: string | null
}

/** Formula info for column selector */
export interface FormulaInfo {
  id: string
  expression: string
}

type HeaderTagAddRemove = Pick<HeaderTagEdit, 'add' | 'remove'>

/** Response from listWithProperties API */
interface ListWithPropertiesResponse {
  notes: NoteWithProperties[]
  hasMore: boolean
  total: number
}

/** Combined views and config data */
interface ViewsQueryData {
  views: ViewConfig[]
  defaultIndex: number
  summaries: Record<string, SummaryConfig>
}

/** Available properties query data */
interface PropertiesQueryData {
  properties: AvailableProperty[]
  builtIn: Array<{ id: string; displayName: string; type: string }>
  formulas: FormulaInfo[]
}

interface UseFolderViewResult {
  // Data
  /** All views for this folder */
  views: ViewConfig[]
  /** Currently active view index */
  activeViewIndex: number
  /** Active view config */
  activeView: ViewConfig | null
  /** Notes with properties for current view */
  notes: NoteWithProperties[]
  /** Total note count */
  totalNotes: number
  /** Server-reported total rows in the scope (even when only the first page is loaded) */
  serverTotal: number
  /** Whether there are more notes to load */
  hasMore: boolean
  /** Whether an incremental or bulk page fetch is currently in flight */
  isFetchingMore: boolean
  /** Timestamp of the last notes query data update (used to re-check bulk load after refresh) */
  notesDataUpdatedAt: number
  /** Available properties for column selector */
  availableProperties: AvailableProperty[]
  /** Built-in columns info */
  builtInColumns: Array<{ id: string; displayName: string; type: string }>
  /** Formulas defined in folder config */
  formulas: FormulaInfo[]
  /** Formulas as a map (name -> expression) for table rendering */
  formulasMap: Record<string, string>
  /** Summary configurations per column */
  summaries: Record<string, SummaryConfig>

  // State
  /** Loading state */
  isLoading: boolean
  /** Error message if any */
  error: string | null
  /** Whether the folder was not found (T115) */
  folderNotFound: boolean

  // Actions
  /** Set active view by index */
  setActiveViewIndex: (index: number) => void
  /** Update current view configuration */
  updateView: (view: Partial<ViewConfig>) => Promise<void>
  /** Set a specific view as default by index */
  setViewAsDefault: (index: number) => Promise<void>
  /** Add a new view, make it active and resolve to its index in the saved list */
  addView: (view: ViewConfig) => Promise<number>
  /** Delete a view by name */
  deleteView: (viewName: string) => Promise<void>
  /** Rename a view in place by index */
  renameView: (index: number, newName: string) => Promise<void>
  /** Update column configuration for current view */
  updateColumns: (columns: ColumnConfig[]) => Promise<void>
  /** Update sort order for current view */
  updateSorting: (order: Array<{ property: string; direction: 'asc' | 'desc' }>) => Promise<void>
  /** Update display name for a property/column */
  updateDisplayName: (columnId: string, displayName: string) => Promise<void>
  /** Update filter expression for current view */
  updateFilters: (filters: FilterExpression | undefined) => Promise<void>
  /** Update summary configuration for a column */
  updateSummaryConfig: (columnId: string, config: SummaryConfig | undefined) => Promise<void>
  /** Toggle showSummaries for current view */
  toggleShowSummaries: () => Promise<void>
  /** Update group by configuration for current view - Phase 24 */
  updateGroupBy: (groupBy: GroupByConfig | undefined) => Promise<void>
  /** Add a new formula */
  addFormula: (name: string, expression: string) => Promise<void>
  /** Update an existing formula */
  updateFormula: (name: string, expression: string) => Promise<void>
  /** Delete a formula */
  deleteFormula: (name: string) => Promise<void>
  /** Load more notes (pagination) */
  loadMore: () => Promise<void>
  /** Load all remaining pages in large batches and commit them in one cache update */
  loadAll: () => Promise<NoteWithProperties[]>
  /** Refresh all data */
  refresh: () => Promise<void>
  /** Optimistically remove notes from local state (for immediate UI feedback) */
  removeNotesOptimistically: (noteIds: string[]) => void
  /** Update a property value on a note */
  updateNoteProperty: (noteId: string, propertyId: string, value: unknown) => Promise<void>
  updateNoteHeaderTags: (noteId: string, edit: HeaderTagAddRemove) => Promise<void>
  /**
   * Set (or clear, with `null`) the icon on each note named. Resolves to the
   * inverse of the writes that landed, which replays as Undo.
   */
  updateNoteIcons: (changes: readonly NoteIconChange[]) => Promise<NoteIconChange[]>
  /** Total unfiltered note count (for "showing X of Y") */
  unfilteredCount: number
}

// ============================================================================
// Hook
// ============================================================================

/**
 * Remove undefined values from an object (for YAML serialization)
 */
const cleanUndefinedValues = <T extends Record<string, unknown>>(obj: T): T => {
  const cleaned = { ...obj }
  for (const key of Object.keys(cleaned)) {
    if (cleaned[key] === undefined) {
      delete cleaned[key]
    }
  }
  return cleaned
}

/**
 * Hook for managing folder view data and state.
 * Uses TanStack Query for caching - data persists across tab switches.
 */
export function useFolderView({
  scope,
  pageSize = 100,
  initialViewName,
  extraFilter
}: UseFolderViewOptions): UseFolderViewResult {
  const queryClient = useQueryClient()

  // Local state for user's current view selection
  const [activeViewIndex, setActiveViewIndex] = useState(0)

  // Debounce timer for column updates
  const updateTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  // Debounce timer for in-place renames (live, per-keystroke)
  const renameTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  /** Name on disk for the view being renamed while its write is debounced. */
  const renameOriginRef = useRef<{ index: number; name: string } | null>(null)
  /** The debounced rename's disk write, until its timer fires or another view write runs it. */
  const pendingRenameRef = useRef<(() => Promise<void>) | null>(null)
  /** The debounced view change's disk write (updateView, updateDisplayName), likewise. */
  const pendingUpdateRef = useRef<(() => Promise<void>) | null>(null)
  /** The debounced writes, chained in the order they were scheduled. Each catches its errors. */
  const viewWritesRef = useRef<Promise<void>>(Promise.resolve())

  /** Queues the pending rename write; the name it renames is on disk once the chain gets there. */
  const flushRename = useCallback((): Promise<void> => {
    const write = pendingRenameRef.current
    if (write) {
      pendingRenameRef.current = null
      renameOriginRef.current = null
      if (renameTimeoutRef.current) clearTimeout(renameTimeoutRef.current)
      renameTimeoutRef.current = null
      viewWritesRef.current = viewWritesRef.current.then(write)
    }
    return viewWritesRef.current
  }, [])

  /**
   * Queues every pending debounced write in the order it was scheduled and waits for them. Every
   * other view or config write calls this first: views are addressed by name, and until a rename
   * lands the disk still holds the old one. A view added meanwhile under that old name ("New
   * view") would replace it, and the rename would then turn it into the renamed view, losing the
   * new one. A pending rename is always older than a pending view change, because `renameView`
   * queues a pending change before it schedules.
   */
  const flushViewWrites = useCallback((): Promise<void> => {
    void flushRename()
    const write = pendingUpdateRef.current
    if (write) {
      pendingUpdateRef.current = null
      if (updateTimeoutRef.current) clearTimeout(updateTimeoutRef.current)
      updateTimeoutRef.current = null
      viewWritesRef.current = viewWritesRef.current.then(write)
    }
    return viewWritesRef.current
  }, [flushRename])

  // ============================================================================
  // Queries
  // ============================================================================

  /**
   * T115: Folder existence query - checks if folder exists.
   * Tags have no directory, so this is gated to folder scope only — asking
   * for a tag would always answer "no" and render the missing-folder empty
   * state over a perfectly valid tag.
   */
  const folderExistsQuery = useQuery({
    queryKey: folderViewKeys.folderExists(scope),
    queryFn: async (): Promise<boolean> => {
      if (scope.kind !== 'folder') return true
      return folderViewService.folderExists(scope.path)
    },
    enabled: scope.kind === 'folder',
    staleTime: 60_000, // 60 seconds
    gcTime: 5 * 60 * 1000,
    refetchOnWindowFocus: true
  })

  /**
   * Views query - fetches view configurations and summaries.
   * Summaries live in .folder.md, which only folders have, so tag scope
   * gets an empty summaries map instead of a getConfig call.
   */
  const viewsQuery = useQuery({
    queryKey: folderViewKeys.views(scope),
    queryFn: async (): Promise<ViewsQueryData> => {
      const [viewsResult, configResult] = await Promise.all([
        folderViewService.getViews(scope),
        scope.kind === 'folder' ? folderViewService.getConfig(scope.path) : null
      ])
      return {
        // Only the service's unsaved default uses the shared array. A stored width is
        // explicit, even when it equals the default number of pixels.
        views: viewsResult.views.map((view) =>
          view.columns === DEFAULT_COLUMNS || !view.columns
            ? { ...view, columns: DEFAULT_VIEW.columns }
            : view
        ),
        defaultIndex: viewsResult.defaultIndex,
        summaries: configResult?.config.summaries ?? {}
      }
    },
    staleTime: 30_000, // 30 seconds
    gcTime: 5 * 60 * 1000, // 5 minutes
    // T122: Refetch when window gains focus to pick up external .folder.md changes
    refetchOnWindowFocus: true
  })

  /**
   * Available properties query - fetches column metadata and formulas
   */
  const propertiesQuery = useQuery({
    queryKey: folderViewKeys.availableProperties(scope),
    queryFn: async (): Promise<PropertiesQueryData> => {
      const result = await folderViewService.getAvailableProperties(scope)
      return {
        properties: result.properties,
        builtIn: result.builtIn,
        formulas: result.formulas || []
      }
    },
    staleTime: 60_000, // 60 seconds - metadata changes less frequently
    gcTime: 5 * 60 * 1000,
    // T122: Refetch when window gains focus to pick up external .folder.md changes
    refetchOnWindowFocus: true
  })

  // Get views from query data
  const views = useMemo(() => viewsQuery.data?.views ?? [DEFAULT_VIEW], [viewsQuery.data?.views])
  const summaries = viewsQuery.data?.summaries ?? {}

  // Sync activeViewIndex when views load (only on initial load or invalidation).
  // Done during render via the React-recommended "adjusting state when a prop changes"
  // pattern instead of an effect, so we avoid no-derived-state warnings.
  // When initialViewName is provided (the Home widget, and a folder tab restoring
  // the view it was left on), prefer the named view over the default. A name that
  // no longer matches — renamed, deleted, or reordered away since it was
  // recorded — falls back to the folder's own default rather than an arbitrary
  // index.
  const [initKey, setInitKey] = useState<string | null>(null)
  const desiredInitKey = `${scopeKey(scope)}::${initialViewName ?? ''}`
  if (viewsQuery.data && initKey !== desiredInitKey) {
    setInitKey(desiredInitKey)
    setActiveViewIndex(
      resolveViewIndex(viewsQuery.data.views, initialViewName, viewsQuery.data.defaultIndex)
    )
  }

  // Get active view
  const activeView = views[activeViewIndex] ?? null

  /**
   * Notes infinite query - fetches notes with pagination
   *
   * Note: Query key is stable (based only on scope) to prevent
   * full refetch when columns are added/removed. We fetch all properties
   * so column changes don't require a refetch.
   */
  const notesQuery = useInfiniteQuery({
    queryKey: folderViewKeys.notes(scope),
    queryFn: async ({ pageParam }): Promise<ListWithPropertiesResponse> => {
      // Fetch all available properties to avoid refetch when columns change
      // This is a trade-off: slightly larger payload vs better UX
      const result = await folderViewService.listWithProperties({
        scope,
        // Don't filter properties - fetch all so column changes don't need refetch
        properties: undefined,
        limit: pageSize,
        offset: pageParam
      })
      return {
        notes: result.notes,
        hasMore: result.hasMore,
        total: result.total
      }
    },
    getNextPageParam: (lastPage, allPages) => {
      const totalFetched = allPages.reduce((acc, page) => acc + page.notes.length, 0)
      return lastPage.hasMore ? totalFetched : undefined
    },
    initialPageParam: 0,
    staleTime: 30_000,
    gcTime: 5 * 60 * 1000
  })

  // Flatten notes from infinite query pages
  const notes = useMemo(() => {
    return notesQuery.data?.pages.flatMap((page) => page.notes) ?? []
  }, [notesQuery.data])

  // Client-side filtered notes
  const filteredNotes = useMemo(() => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- local ViewConfig mirrors the preload type with unknown filters/groupBy; the IPC contract type is narrower
    const viewFilters = activeView?.filters as FilterExpression | undefined
    const filters: FilterExpression | undefined =
      extraFilter && viewFilters
        ? { and: [viewFilters, extraFilter] }
        : (extraFilter ?? viewFilters)
    if (!filters) return notes

    try {
      const matchesFilter = compileFilter(filters)
      return notes.filter(matchesFilter)
    } catch (err) {
      log.error('Filter evaluation error:', err)
      return notes
    }
  }, [notes, activeView?.filters, extraFilter])

  // Get properties data from query
  const availableProperties = propertiesQuery.data?.properties ?? []
  const rawBuiltInColumns: Array<{ id: string; displayName: string; type: string }> =
    propertiesQuery.data?.builtIn ??
    BUILT_IN_COLUMNS.map((id) => ({
      id,
      displayName: id.charAt(0).toUpperCase() + id.slice(1),
      type: 'text'
    }))
  // The `displayName` above is a mechanical capitalization of the English column
  // id, never a user value — so it is only the fallback for the translated label.
  const builtInColumns = rawBuiltInColumns.map((col) => ({
    ...col,
    displayName: getColumnLabel(col.id, col.displayName)
  }))
  const formulas = useMemo(
    () => propertiesQuery.data?.formulas ?? [],
    [propertiesQuery.data?.formulas]
  )

  // Formulas map for table rendering
  const formulasMap = useMemo(() => {
    const map: Record<string, string> = {}
    for (const formula of formulas) {
      map[formula.id] = formula.expression
    }
    return map
  }, [formulas])

  // ============================================================================
  // Actions
  // ============================================================================

  /**
   * Update current view configuration with optimistic update
   */
  const updateView = useCallback(
    async (updates: Partial<ViewConfig>) => {
      if (!activeView) return

      const updatedView: ViewConfig = cleanUndefinedValues({ ...activeView, ...updates })

      // Optimistic update to cache
      queryClient.setQueryData<ViewsQueryData>(folderViewKeys.views(scope), (old) => {
        if (!old) return old
        const newViews = [...old.views]
        newViews[activeViewIndex] = updatedView
        return { ...old, views: newViews }
      })

      // Debounce the save to avoid too many writes
      if (updateTimeoutRef.current) {
        clearTimeout(updateTimeoutRef.current)
      }

      pendingUpdateRef.current = async () => {
        try {
          const result = await folderViewService.setView(
            scope,
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- local ViewConfig mirrors the preload type with unknown filters/groupBy; the IPC contract type is narrower
            updatedView as unknown as ContractViewConfig
          )

          if (!result.success) {
            throw new Error(result.error || 'Failed to save view')
          }
        } catch (err) {
          log.error('updateView failed:', err)
          // Revert on error
          void queryClient.invalidateQueries({ queryKey: folderViewKeys.views(scope) })
        }
      }
      updateTimeoutRef.current = setTimeout(() => void flushViewWrites(), 300)
    },
    [activeView, activeViewIndex, scope, queryClient, flushViewWrites]
  )

  /**
   * Add a new view
   */
  const addView = useCallback(
    async (view: ViewConfig) => {
      try {
        await flushViewWrites()
        const result = await folderViewService.setView(
          scope,
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- local ViewConfig mirrors the preload type with unknown filters/groupBy; the IPC contract type is narrower
          view as unknown as ContractViewConfig
        )

        if (!result.success) {
          throw new Error(result.error || 'Failed to save view')
        }

        // Invalidate to refetch views
        await queryClient.invalidateQueries({ queryKey: folderViewKeys.views(scope) })

        // The new view is not always appended: on a folder with no `.folder.md` it replaces the
        // implicit Default, so its index is read back from the saved list.
        const newData = queryClient.getQueryData<ViewsQueryData>(folderViewKeys.views(scope))
        const newIndex = newData?.views.findIndex((v) => v.name === view.name) ?? -1
        if (newIndex < 0) throw new Error(`View "${view.name}" is missing after save`)
        setActiveViewIndex(newIndex)
        return newIndex
      } catch (err) {
        log.error('addView failed:', err)
        throw err
      }
    },
    [scope, queryClient, flushViewWrites]
  )

  /**
   * Delete a view by name
   */
  const deleteView = useCallback(
    async (viewName: string) => {
      try {
        await flushViewWrites()
        const result = await folderViewService.deleteView(scope, viewName)

        if (!result.success) {
          throw new Error(result.error || 'Failed to delete view')
        }

        // Invalidate to refetch views
        await queryClient.invalidateQueries({ queryKey: folderViewKeys.views(scope) })

        // Adjust active index if needed
        const newData = queryClient.getQueryData<ViewsQueryData>(folderViewKeys.views(scope))
        if (newData && activeViewIndex >= newData.views.length) {
          setActiveViewIndex(Math.max(0, newData.views.length - 1))
        }
      } catch (err) {
        log.error('deleteView failed:', err)
        throw err
      }
    },
    [scope, queryClient, activeViewIndex, flushViewWrites]
  )

  /**
   * Rename a view in place by index. Safe to call on every keystroke: the cache
   * updates optimistically right away and the disk write is debounced.
   *
   * The write goes through `setView` with `previousName`, which replaces the
   * view in place for both folder and tag scopes. Every keystroke renames the
   * cache, so the name still on disk is remembered in `renameOriginRef` until
   * the debounced write lands.
   * Empty names and names that collide with another view are skipped.
   */
  const renameView = useCallback(
    async (index: number, newName: string) => {
      const target = views[index]
      if (!target) return
      const name = newName.trim()
      if (!name || name === target.name) return
      const collides = views.some(
        (v, i) => i !== index && v.name.toLowerCase() === name.toLowerCase()
      )
      if (collides) return

      // A view change scheduled before this rename writes first, under the name it had then.
      if (pendingUpdateRef.current) void flushViewWrites()
      const newViews = views.map((v, i) => (i === index ? { ...v, name } : v))
      if (renameOriginRef.current?.index !== index) {
        renameOriginRef.current = { index, name: target.name }
      }
      const persistedName = renameOriginRef.current.name
      const renamed = newViews[index]

      // Optimistic update to cache
      queryClient.setQueryData<ViewsQueryData>(folderViewKeys.views(scope), (old) =>
        old ? { ...old, views: newViews } : old
      )

      // Debounce the disk write to avoid thrashing on every keystroke
      if (renameTimeoutRef.current) {
        clearTimeout(renameTimeoutRef.current)
      }
      pendingRenameRef.current = async () => {
        try {
          if (persistedName === name) return
          const result = await folderViewService.setView(
            scope,
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- local ViewConfig mirrors the preload type with unknown filters/groupBy; the IPC contract type is narrower
            renamed as unknown as ContractViewConfig,
            persistedName
          )

          if (!result.success) {
            throw new Error(result.error || 'Failed to rename view')
          }
        } catch (err) {
          log.error('renameView failed:', err)
          // Revert on error
          void queryClient.invalidateQueries({ queryKey: folderViewKeys.views(scope) })
        }
      }
      renameTimeoutRef.current = setTimeout(() => void flushRename(), 300)
    },
    [views, scope, queryClient, flushRename, flushViewWrites]
  )

  /**
   * Set a specific view as default by index
   */
  const setViewAsDefault = useCallback(
    async (index: number) => {
      const targetView = views[index]
      if (!targetView) {
        log.error('setViewAsDefault invalid index:', index)
        return
      }

      // Optimistic update to cache
      queryClient.setQueryData<ViewsQueryData>(folderViewKeys.views(scope), (old) => {
        if (!old) return old
        return {
          ...old,
          views: old.views.map((v, i) => ({ ...v, default: i === index })),
          defaultIndex: index
        }
      })

      try {
        await flushViewWrites()
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- local ViewConfig mirrors the preload type with unknown filters/groupBy; the IPC contract type is narrower
        const result = await folderViewService.setView(scope, {
          ...targetView,
          default: true
        } as unknown as ContractViewConfig)

        if (!result.success) {
          throw new Error(result.error || 'Failed to set default view')
        }

        setActiveViewIndex(index)
      } catch (err) {
        log.error('setViewAsDefault failed:', err)
        // Revert on error
        void queryClient.invalidateQueries({ queryKey: folderViewKeys.views(scope) })
        throw err
      }
    },
    [views, scope, queryClient, flushViewWrites]
  )

  /**
   * Update column configuration for current view
   */
  const updateColumns = useCallback(
    async (columns: ColumnConfig[]) => {
      await updateView({ columns })
    },
    [updateView]
  )

  /**
   * Update sort order for current view
   */
  const updateSorting = useCallback(
    async (order: Array<{ property: string; direction: 'asc' | 'desc' }>) => {
      await updateView({ order })
    },
    [updateView]
  )

  /**
   * Update filter expression for current view
   */
  const updateFilters = useCallback(
    async (filters: FilterExpression | undefined) => {
      await updateView({ filters })
    },
    [updateView]
  )

  /**
   * Update summary configuration for a column
   */
  const updateSummaryConfig = useCallback(
    async (columnId: string, config: SummaryConfig | undefined) => {
      // Summaries live in .folder.md, which only folders have.
      if (scope.kind !== 'folder') {
        log.warn('updateSummaryConfig is not supported for tag scope yet')
        return
      }
      try {
        await flushViewWrites()
        const configResult = await folderViewService.getConfig(scope.path)
        const existingConfig = configResult.config

        const updatedSummaries = {
          ...existingConfig.summaries
        }
        if (config) {
          updatedSummaries[columnId] = config
        } else {
          delete updatedSummaries[columnId]
        }

        await folderViewService.setConfig(scope.path, {
          ...existingConfig,
          summaries: Object.keys(updatedSummaries).length > 0 ? updatedSummaries : undefined
        })

        // Update cache
        queryClient.setQueryData<ViewsQueryData>(folderViewKeys.views(scope), (old) => {
          if (!old) return old
          return { ...old, summaries: updatedSummaries }
        })
      } catch (err) {
        log.error('updateSummaryConfig failed:', err)
      }
    },
    [scope, queryClient, flushViewWrites]
  )

  /**
   * Toggle showSummaries for current view
   */
  const toggleShowSummaries = useCallback(async () => {
    await updateView({ showSummaries: !activeView?.showSummaries })
  }, [updateView, activeView?.showSummaries])

  /**
   * Update group by configuration for current view
   */
  const updateGroupBy = useCallback(
    async (groupBy: GroupByConfig | undefined) => {
      await updateView({ groupBy })
    },
    [updateView]
  )

  /**
   * Update display name for a property/column
   */
  const updateDisplayName = useCallback(
    async (columnId: string, displayName: string) => {
      if (!activeView) return

      const updatedColumns = (activeView.columns || []).map((col) =>
        col.id === columnId ? { ...col, displayName } : col
      )

      const updatedView: ViewConfig = { ...activeView, columns: updatedColumns }

      // Optimistic update
      queryClient.setQueryData<ViewsQueryData>(folderViewKeys.views(scope), (old) => {
        if (!old) return old
        const newViews = [...old.views]
        newViews[activeViewIndex] = updatedView
        return { ...old, views: newViews }
      })

      // Debounce the save
      if (updateTimeoutRef.current) {
        clearTimeout(updateTimeoutRef.current)
      }

      pendingUpdateRef.current = async () => {
        try {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- local ViewConfig mirrors the preload type with unknown filters/groupBy; the IPC contract type is narrower
          await folderViewService.setView(scope, updatedView as unknown as ContractViewConfig)

          // The properties.{id}.displayName record lives in .folder.md,
          // which only folders have — the per-view column override above
          // is all a tag scope gets for now.
          if (scope.kind === 'folder') {
            const configResult = await folderViewService.getConfig(scope.path)
            const existingConfig = configResult.config

            const updatedConfig = {
              ...existingConfig,
              properties: {
                ...existingConfig.properties,
                [columnId]: {
                  ...existingConfig.properties?.[columnId],
                  displayName
                }
              }
            }

            await folderViewService.setConfig(scope.path, updatedConfig)
          }
        } catch (err) {
          log.error('Failed to save display name:', err)
          void queryClient.invalidateQueries({ queryKey: folderViewKeys.views(scope) })
        }
      }
      updateTimeoutRef.current = setTimeout(() => void flushViewWrites(), 300)
    },
    [activeView, activeViewIndex, scope, queryClient, flushViewWrites]
  )

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = notesQuery

  /** Load more notes (pagination) */
  const loadMore = useCallback(async () => {
    if (hasNextPage && !isFetchingNextPage) {
      await fetchNextPage()
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  const scopeKind = scope.kind
  const scopeValue = scope.kind === 'folder' ? scope.path : scope.tag
  const andTagsKey = scope.kind === 'tag' && scope.andTags?.length ? scope.andTags.join('\0') : ''
  // Memoize scope by its primitive fields so callers passing a fresh scope object
  // literal on re-render do not churn `loadAll`'s callback identity.
  const stableScope = useMemo<ViewScope>(
    () =>
      scopeKind === 'folder'
        ? { kind: 'folder', path: scopeValue }
        : {
            kind: 'tag',
            tag: scopeValue,
            ...(andTagsKey ? { andTags: andTagsKey.split('\0') } : {})
          },
    [scopeKind, scopeValue, andTagsKey]
  )
  const currentScopeKey = scopeKey(stableScope)
  // Scoped to `{ scopeKey, loadId }` and cleared in render on scope switch so switching
  // A -> B (or A -> B -> A while A's old loadAll is still in flight) never leaks `isLoadingAll`
  // onto another folder or triggers setState-in-effect warnings.
  const [loadingAllState, setLoadingAllState] = useState<{
    scopeKey: string
    loadId: number
  } | null>(null)
  const [trackedScopeKey, setTrackedScopeKey] = useState(currentScopeKey)
  if (trackedScopeKey !== currentScopeKey) {
    setTrackedScopeKey(currentScopeKey)
    if (loadingAllState !== null) {
      setLoadingAllState(null)
    }
  }
  const isLoadingAll = loadingAllState?.scopeKey === currentScopeKey
  const bulkLoadIdRef = useRef(0)
  const inFlightLoadAllRef = useRef<{
    scopeKey: string
    loadId: number
    promise: Promise<NoteWithProperties[]>
  } | null>(null)

  useEffect(() => {
    return () => {
      bulkLoadIdRef.current += 1
      inFlightLoadAllRef.current = null
    }
  }, [currentScopeKey])

  /**
   * Fetch every remaining page in `FOLDER_VIEW_BULK_PAGE_SIZE` batches outside React state and
   * commit them in a single cache write, avoiding N intermediate table rebuilds when client-side
   * sorting, filtering, search, grouping, summaries, or charts require the full set.
   */
  const loadAll = useCallback((): Promise<NoteWithProperties[]> => {
    const targetScopeKey = scopeKey(stableScope)
    const inFlight = inFlightLoadAllRef.current
    if (inFlight?.scopeKey === targetScopeKey) {
      return inFlight.promise
    }

    const key = folderViewKeys.notes(stableScope)
    const loadId = ++bulkLoadIdRef.current
    setLoadingAllState({ scopeKey: targetScopeKey, loadId })

    const run = async (): Promise<NoteWithProperties[]> => {
      const MAX_ATTEMPTS = 3

      try {
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
          const existing = queryClient.getQueryData<InfiniteData<ListWithPropertiesResponse>>(key)
          if (!existing || existing.pages.length === 0) return []
          const lastPage = existing.pages[existing.pages.length - 1]
          if (!lastPage.hasMore) {
            return existing.pages.flatMap((page) => page.notes)
          }

          const startUpdatedAt = queryClient.getQueryState(key)?.dataUpdatedAt ?? 0
          const startOffset = existing.pages.reduce((acc, page) => acc + page.notes.length, 0)
          let offset = startOffset
          let hasMoreRemaining: boolean = lastPage.hasMore
          const addedPages: ListWithPropertiesResponse[] = []
          const addedParams: number[] = []

          while (hasMoreRemaining) {
            if (bulkLoadIdRef.current !== loadId) return []
            const result = await folderViewService.listWithProperties({
              scope: stableScope,
              properties: undefined,
              limit: FOLDER_VIEW_BULK_PAGE_SIZE,
              offset
            })
            if (bulkLoadIdRef.current !== loadId) return []
            const page: ListWithPropertiesResponse = {
              notes: result.notes,
              hasMore: result.hasMore,
              total: result.total
            }
            addedPages.push(page)
            addedParams.push(offset)
            if (page.notes.length === 0) break
            offset += page.notes.length
            hasMoreRemaining = page.hasMore
          }

          if (bulkLoadIdRef.current !== loadId) return []
          if (addedPages.length === 0) {
            return existing.pages.flatMap((page) => page.notes)
          }

          // If a concurrent `loadMore()` or invalidation shifted the cache while we fetched,
          // retry cleanly from the fresh cache state instead of stranding partial rows.
          const currentUpdatedAt = queryClient.getQueryState(key)?.dataUpdatedAt ?? 0
          const currentData =
            queryClient.getQueryData<InfiniteData<ListWithPropertiesResponse>>(key)
          const currentLoaded =
            currentData?.pages.reduce((acc, page) => acc + page.notes.length, 0) ?? -1
          if (currentUpdatedAt !== startUpdatedAt || currentLoaded !== startOffset) {
            continue
          }

          let committed: NoteWithProperties[] = []
          queryClient.setQueryData<InfiniteData<ListWithPropertiesResponse>>(key, (current) => {
            if (!current) return current
            const nextPages = [...current.pages, ...addedPages]
            committed = nextPages.flatMap((page) => page.notes)
            return {
              pages: nextPages,
              pageParams: [...current.pageParams, ...addedParams]
            }
          })
          return committed
        }

        const fallback = queryClient.getQueryData<InfiniteData<ListWithPropertiesResponse>>(key)
        return fallback?.pages.flatMap((page) => page.notes) ?? []
      } catch (err) {
        log.error('loadAll failed:', err)
        const fallback = queryClient.getQueryData<InfiniteData<ListWithPropertiesResponse>>(key)
        return fallback?.pages.flatMap((page) => page.notes) ?? []
      } finally {
        if (inFlightLoadAllRef.current?.loadId === loadId) {
          inFlightLoadAllRef.current = null
        }
        setLoadingAllState((prev) => (prev?.loadId === loadId ? null : prev))
      }
    }

    const promise = run()
    inFlightLoadAllRef.current = { scopeKey: targetScopeKey, loadId, promise }
    return promise
  }, [queryClient, stableScope])

  /**
   * Optimistically remove notes from the query cache
   */
  const removeNotesOptimistically = useCallback(
    (noteIds: string[]) => {
      const idSet = new Set(noteIds)

      queryClient.setQueryData<InfiniteData<ListWithPropertiesResponse>>(
        folderViewKeys.notes(scope),
        (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              notes: page.notes.filter((note) => !idSet.has(note.id))
            }))
          }
        }
      )
    },
    [queryClient, scope]
  )

  /**
   * Update a single property on a note with optimistic cache update.
   */
  const updateNoteProperty = useCallback(
    async (noteId: string, propertyId: string, value: unknown) => {
      const previousData = queryClient.getQueryData<InfiniteData<ListWithPropertiesResponse>>(
        folderViewKeys.notes(scope)
      )

      const currentProperties = (() => {
        if (!previousData) return {}
        for (const page of previousData.pages) {
          const note = page.notes.find((item) => item.id === noteId)
          if (note) return note.properties ?? {}
        }
        return {}
      })()

      const nextProperties: Record<string, unknown> = { ...currentProperties }
      if (value === undefined) {
        delete nextProperties[propertyId]
      } else {
        nextProperties[propertyId] = value
      }

      queryClient.setQueryData<InfiniteData<ListWithPropertiesResponse>>(
        folderViewKeys.notes(scope),
        (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              notes: page.notes.map((note) =>
                note.id === noteId ? { ...note, properties: nextProperties } : note
              )
            }))
          }
        }
      )

      try {
        const result = await propertiesService.set(noteId, nextProperties, currentProperties)
        if (!result.success) {
          throw new Error(result.error ?? 'Failed to update property')
        }
      } catch (err) {
        log.error('Failed to update property:', err)
        toast.error(getI18n().getFixedT(null, 'notes')('phaseI.toasts.failedToUpdateProperty'))
        if (previousData) {
          queryClient.setQueryData(folderViewKeys.notes(scope), previousData)
        }
      }
    },
    [scope, queryClient]
  )

  /**
   * Add or remove tags in a note's header, with an optimistic cache update.
   */
  const updateNoteHeaderTags = useCallback(
    async (noteId: string, edit: HeaderTagAddRemove) => {
      const previousData = queryClient.getQueryData<InfiniteData<ListWithPropertiesResponse>>(
        folderViewKeys.notes(scope)
      )

      queryClient.setQueryData<InfiniteData<ListWithPropertiesResponse>>(
        folderViewKeys.notes(scope),
        (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              notes: page.notes.map((note) => {
                if (note.id !== noteId) return note
                const kept = note.tags.filter((t) => !edit.remove?.includes(t))
                const added = (edit.add ?? []).filter((t) => !kept.includes(t))
                return { ...note, tags: [...kept, ...added] }
              })
            }))
          }
        }
      )

      try {
        const result = await notesService.update({ id: noteId, headerTags: edit })
        if (!result.success) {
          throw new Error(result.error ?? 'Failed to update tags')
        }
      } catch (err) {
        log.error('Failed to update tags:', err)
        toast.error(getI18n().getFixedT(null, 'notes')('phaseI.toasts.failedToUpdateTags'))
        if (previousData) {
          queryClient.setQueryData(folderViewKeys.notes(scope), previousData)
        }
      }
    },
    [scope, queryClient]
  )

  /**
   * Set or clear icons with an optimistic cache update.
   *
   * `null` removes an icon. Each note gets its own `notesService.update`, so a
   * bulk apply produces one sync push per note. A note whose write fails is
   * rolled back alone, because restoring the whole cache snapshot would also
   * revert the notes that succeeded.
   */
  const updateNoteIcons = useCallback(
    async (changes: readonly NoteIconChange[]): Promise<NoteIconChange[]> => {
      const key = folderViewKeys.notes(scope)
      const previousAppearance = new Map<
        string,
        { emoji: string | null; iconColor: string | null }
      >()
      for (const page of queryClient.getQueryData<InfiniteData<ListWithPropertiesResponse>>(key)
        ?.pages ?? []) {
        for (const note of page.notes) {
          previousAppearance.set(note.id, {
            emoji: note.emoji ?? null,
            iconColor: note.iconColor ?? null
          })
        }
      }

      const patchCache = (
        patches: ReadonlyMap<string, { emoji?: string | null; iconColor?: string | null }>
      ): void => {
        queryClient.setQueryData<InfiniteData<ListWithPropertiesResponse>>(key, (old) => {
          if (!old) return old
          return {
            ...old,
            pages: old.pages.map((page) => ({
              ...page,
              notes: page.notes.map((note) => {
                const patch = patches.get(note.id)
                if (!patch) return note
                const nextEmoji = 'emoji' in patch ? (patch.emoji ?? null) : note.emoji
                const nextIconColor =
                  'iconColor' in patch
                    ? (patch.iconColor ?? null)
                    : patch.emoji === null
                      ? null
                      : note.iconColor
                return { ...note, emoji: nextEmoji, iconColor: nextIconColor }
              })
            }))
          }
        })
      }

      patchCache(new Map(changes.map((change) => [change.noteId, change])))

      const landed = await Promise.all(
        changes.map(async (change) => {
          try {
            const result = await notesService.update({
              id: change.noteId,
              ...('emoji' in change ? { emoji: change.emoji } : {}),
              ...('iconColor' in change ? { iconColor: change.iconColor } : {})
            })
            if (!result.success) {
              throw new Error(result.error ?? 'Failed to update icon')
            }
            return true
          } catch (err) {
            log.error('Failed to update icon:', { noteId: change.noteId, err })
            return false
          }
        })
      )

      const inverse = (change: NoteIconChange): NoteIconChange => {
        const prev = previousAppearance.get(change.noteId) ?? { emoji: null, iconColor: null }
        return {
          noteId: change.noteId,
          ...('emoji' in change ? { emoji: prev.emoji } : {}),
          ...('iconColor' in change || change.emoji === null ? { iconColor: prev.iconColor } : {})
        }
      }
      const failed = changes.filter((_, i) => !landed[i]).map(inverse)
      if (failed.length > 0) {
        toast.error(getI18n().getFixedT(null, 'notes')('phaseI.toasts.failedToUpdateIcon'))
        patchCache(new Map(failed.map((change) => [change.noteId, change])))
      }
      return changes.filter((_, i) => landed[i]).map(inverse)
    },
    [scope, queryClient]
  )

  /**
   * Refresh all data by invalidating queries
   */
  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: folderViewKeys.views(scope) }),
      queryClient.invalidateQueries({ queryKey: folderViewKeys.availableProperties(scope) }),
      queryClient.invalidateQueries({ queryKey: folderViewKeys.notes(scope) })
    ])
  }, [queryClient, scope])

  // ============================================================================
  // Formula Methods
  // ============================================================================

  /**
   * Add a new formula
   */
  const addFormula = useCallback(
    async (name: string, expression: string) => {
      // Formulas live in .folder.md, which only folders have.
      if (scope.kind !== 'folder') {
        throw new Error('Formulas are not supported for tag scope yet')
      }
      try {
        await flushViewWrites()
        const configResult = await folderViewService.getConfig(scope.path)
        const existingConfig = configResult.config

        const updatedFormulas = {
          ...existingConfig.formulas,
          [name]: expression
        }

        await folderViewService.setConfig(scope.path, {
          ...existingConfig,
          formulas: updatedFormulas
        })

        // Invalidate to refetch
        void queryClient.invalidateQueries({
          queryKey: folderViewKeys.availableProperties(scope)
        })
      } catch (err) {
        log.error('addFormula failed:', err)
        throw err
      }
    },
    [scope, queryClient, flushViewWrites]
  )

  /**
   * Update an existing formula
   */
  const updateFormula = useCallback(
    async (name: string, expression: string) => {
      // Formulas live in .folder.md, which only folders have.
      if (scope.kind !== 'folder') {
        throw new Error('Formulas are not supported for tag scope yet')
      }
      try {
        await flushViewWrites()
        const configResult = await folderViewService.getConfig(scope.path)
        const existingConfig = configResult.config

        const updatedFormulas = {
          ...existingConfig.formulas,
          [name]: expression
        }

        await folderViewService.setConfig(scope.path, {
          ...existingConfig,
          formulas: updatedFormulas
        })

        // Invalidate to refetch
        void queryClient.invalidateQueries({
          queryKey: folderViewKeys.availableProperties(scope)
        })
      } catch (err) {
        log.error('updateFormula failed:', err)
        throw err
      }
    },
    [scope, queryClient, flushViewWrites]
  )

  /**
   * Delete a formula
   */
  const deleteFormula = useCallback(
    async (name: string) => {
      // Formulas live in .folder.md, which only folders have.
      if (scope.kind !== 'folder') {
        throw new Error('Formulas are not supported for tag scope yet')
      }
      try {
        await flushViewWrites()
        const configResult = await folderViewService.getConfig(scope.path)
        const existingConfig = configResult.config

        const updatedFormulas = { ...existingConfig.formulas }
        delete updatedFormulas[name]

        await folderViewService.setConfig(scope.path, {
          ...existingConfig,
          formulas: Object.keys(updatedFormulas).length > 0 ? updatedFormulas : undefined
        })

        // Invalidate to refetch
        void queryClient.invalidateQueries({
          queryKey: folderViewKeys.availableProperties(scope)
        })
      } catch (err) {
        log.error('deleteFormula failed:', err)
        throw err
      }
    },
    [scope, queryClient, flushViewWrites]
  )

  // ============================================================================
  // Effects
  // ============================================================================

  // Cleanup debounce timer
  useEffect(() => {
    return () => {
      if (updateTimeoutRef.current) {
        clearTimeout(updateTimeoutRef.current)
      }
    }
  }, [])

  // Note: Event listeners for cache sync are handled globally in useFolderViewEvents()
  // This ensures all folder-view tabs stay in sync even when unmounted

  // Ported from the deleted `useTagItems` — tag scope only, a folder has no
  // tag to match against. `tags:notes-changed` carries the tag (pin/unpin,
  // tag added or removed on a note, task/inbox tag changes); `notes:tags-changed`
  // carries none — inline tag editing fires it — so it invalidates
  // unconditionally.
  //
  // Callers pass an object literal for `scope`, a new reference every
  // render, so the effect depends on `scopeKey(scope)` (stable per logical
  // scope) instead of `scope` itself to avoid resubscribing on every render.
  useEffect(() => {
    if (scope.kind !== 'tag') return undefined
    const currentTag = scope.tag
    const rereadNotes = () => rereadQueries(queryClient, folderViewKeys.notes(scope))
    const rereadAll = () => {
      rereadQueries(queryClient, folderViewKeys.views(scope))
      rereadQueries(queryClient, folderViewKeys.availableProperties(scope))
      rereadNotes()
    }
    // The view was read before these listeners went live, and a change in between sent its
    // event to nobody: read it again once they listen.
    return subscribeToEvents(
      [
        (live) =>
          onTagNotesChanged((event) => {
            if (foldTag(event.tag) === foldTag(currentTag)) rereadNotes()
          }, live),
        (live) => onTagsChanged(rereadAll, live)
      ],
      rereadAll
    )
    // oxlint-disable-next-line react/exhaustive-deps
  }, [scopeKey(scope), queryClient])

  // ============================================================================
  // Return
  // ============================================================================

  return {
    // Data
    views,
    activeViewIndex,
    activeView,
    notes: filteredNotes,
    totalNotes: filteredNotes.length,
    serverTotal: notesQuery.data?.pages[0]?.total ?? notes.length,
    unfilteredCount: notes.length,
    hasMore: notesQuery.hasNextPage ?? false,
    isFetchingMore: notesQuery.isFetchingNextPage || isLoadingAll,
    notesDataUpdatedAt: notesQuery.dataUpdatedAt,
    availableProperties,
    builtInColumns,
    formulas,
    formulasMap,
    summaries,

    // State - use query states for proper caching behavior
    isLoading: viewsQuery.isLoading || propertiesQuery.isLoading || notesQuery.isLoading,
    error:
      viewsQuery.error?.message ??
      propertiesQuery.error?.message ??
      notesQuery.error?.message ??
      null,
    // T115: Folder not found detection
    folderNotFound: folderExistsQuery.data === false,

    // Actions
    setActiveViewIndex,
    updateView,
    setViewAsDefault,
    addView,
    deleteView,
    renameView,
    updateColumns,
    updateSorting,
    updateFilters,
    updateSummaryConfig,
    toggleShowSummaries,
    updateGroupBy,
    updateDisplayName,
    addFormula,
    updateFormula,
    deleteFormula,
    loadMore,
    loadAll,
    refresh,
    removeNotesOptimistically,
    updateNoteProperty,
    updateNoteHeaderTags,
    updateNoteIcons
  }
}

export default useFolderView
