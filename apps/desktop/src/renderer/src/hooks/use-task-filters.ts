import { useState, useEffect, useMemo, useCallback } from 'react'
import { toast } from 'sonner'
import { useT } from '@memry/i18n/renderer'
import { createLogger } from '@/lib/logger'
import { extractErrorMessage } from '@/lib/ipc-error'

import type { Task } from '@/data/task-model'

import type { TaskFilters, TaskSort, SavedFilter, Project, DueDateFilter } from '@/data/tasks-data'
import { defaultFilters, defaultSort } from '@/data/tasks-data'
import { applyFiltersAndSortWithContext, hasActiveFilters } from '@/lib/task-utils'
import type { TaskNoteIndex } from '@/lib/task-note-index'
import {
  savedFiltersService,
  onSavedFilterCreated,
  onSavedFilterUpdated,
  onSavedFilterDeleted,
  type SavedFilter as DbSavedFilter,
  type SavedFilterConfig,
  type SavedFilterUpdateInput
} from '@/services/saved-filters-service'
import { onSyncedRecords } from '@/services/sync-service'

const log = createLogger('Hook:TaskFilters')

// ============================================================================
// DEBOUNCE HOOK
// ============================================================================

/**
 * Hook to debounce a value
 */
export const useDebouncedValue = <T>(value: T, delay: number): T => {
  const [debouncedValue, setDebouncedValue] = useState<T>(value)

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedValue(value)
    }, delay)

    return () => {
      clearTimeout(timer)
    }
  }, [value, delay])

  return debouncedValue
}

// ============================================================================
// PERSISTENCE HELPERS
// ============================================================================

const getDefaultSortForView = (activeView: string): TaskSort =>
  activeView === 'kanban' ? { field: 'status', direction: 'asc' } : defaultSort

export const FILTERS_STORAGE_KEY = 'taskFilters'
const SORT_STORAGE_KEY = 'taskSortPrefs'
export const SAVED_FILTERS_KEY = 'savedTaskFilters'

interface PersistedFilterState {
  filters: TaskFilters
  lastUpdated: string
}

interface PersistedSortState {
  sort: TaskSort
  lastUpdated: string
}

const getFilterKey = (selectedType: string, selectedId: string): string =>
  `${selectedType}-${selectedId}`

const getSortKey = (selectedType: string, selectedId: string, activeView: string): string =>
  `${selectedType}-${selectedId}-${activeView}`

const persistFilterState = (filterKey: string, filters: TaskFilters): void => {
  try {
    const stored = JSON.parse(localStorage.getItem(FILTERS_STORAGE_KEY) || '{}')
    stored[filterKey] = { filters, lastUpdated: new Date().toISOString() }
    localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(stored))
  } catch (err) {
    log.error('Failed to persist filters:', err)
  }
}

const persistSortState = (sortKey: string, sort: TaskSort): void => {
  try {
    const stored = JSON.parse(localStorage.getItem(SORT_STORAGE_KEY) || '{}')
    stored[sortKey] = { sort, lastUpdated: new Date().toISOString() }
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(stored))
  } catch (err) {
    log.error('Failed to persist sort:', err)
  }
}

const loadPersistedFilterState = (filterKey: string): PersistedFilterState | null => {
  try {
    const stored = JSON.parse(localStorage.getItem(FILTERS_STORAGE_KEY) || '{}')
    return stored[filterKey] || null
  } catch (err) {
    log.error('Failed to load persisted filters:', err)
    return null
  }
}

/**
 * Read persisted filters for a key, backfilled over defaultFilters.
 * Entries written by older app builds may lack fields (e.g. `tags`)
 * added after they were saved — merging over defaultFilters keeps them safe.
 */
export const readPersistedFilterState = (filterKey: string): TaskFilters => ({
  ...defaultFilters,
  ...loadPersistedFilterState(filterKey)?.filters
})

const loadPersistedSortState = (sortKey: string): PersistedSortState | null => {
  try {
    const stored = JSON.parse(localStorage.getItem(SORT_STORAGE_KEY) || '{}')
    return stored[sortKey] || null
  } catch (err) {
    log.error('Failed to load persisted sort:', err)
    return null
  }
}

/**
 * Load saved filters from localStorage (fallback for backwards compatibility)
 */
export const loadSavedFilters = (): SavedFilter[] => {
  try {
    const stored = localStorage.getItem(SAVED_FILTERS_KEY)
    if (!stored) return []
    const parsed = JSON.parse(stored)
    // Convert date strings back to Date objects. Entries written by older app
    // builds may lack fields (e.g. `tags`) added after they were saved —
    // merging over defaultFilters keeps them safe (same reasoning as
    // readPersistedFilterState).
    return parsed.map((f: SavedFilter) => ({
      ...f,
      filters: { ...defaultFilters, ...f.filters },
      createdAt: new Date(f.createdAt)
    }))
  } catch (err) {
    log.error('Failed to load saved filters:', err)
    return []
  }
}

// ============================================================================
// MAIN FILTER STATE HOOK
// ============================================================================

interface UseFilterStateOptions {
  selectedType: string
  selectedId: string
  activeView: string
  persistFilters?: boolean
}

interface UseFilterStateReturn {
  filters: TaskFilters
  sort: TaskSort
  updateFilters: (updates: Partial<TaskFilters>) => void
  updateSort: (sort: TaskSort) => void
  clearFilters: () => void
  hasActiveFilters: boolean
}

/**
 * Hook to manage filter state with optional persistence
 */
export const useFilterState = ({
  selectedType,
  selectedId,
  activeView,
  persistFilters: shouldPersist = true
}: UseFilterStateOptions): UseFilterStateReturn => {
  const filterKey = getFilterKey(selectedType, selectedId)
  const sortKey = getSortKey(selectedType, selectedId, activeView)

  const getInitialFilters = useCallback(
    (key: string): TaskFilters => {
      if (!shouldPersist) return defaultFilters
      return readPersistedFilterState(key)
    },
    [shouldPersist]
  )

  const getInitialSort = useCallback(
    (key: string): TaskSort => {
      const defaultSortForView = getDefaultSortForView(activeView)
      if (!shouldPersist) return defaultSortForView
      return loadPersistedSortState(key)?.sort || defaultSortForView
    },
    [activeView, shouldPersist]
  )

  const [filterState, setFilterState] = useState(() => ({
    key: filterKey,
    filters: getInitialFilters(filterKey)
  }))

  const [sortState, setSortState] = useState(() => ({
    key: sortKey,
    sort: getInitialSort(sortKey)
  }))

  const filters = filterState.key === filterKey ? filterState.filters : getInitialFilters(filterKey)
  const sort = sortState.key === sortKey ? sortState.sort : getInitialSort(sortKey)

  const updateFilters = useCallback(
    (updates: Partial<TaskFilters>) => {
      setFilterState((prev) => {
        const baseFilters = prev.key === filterKey ? prev.filters : getInitialFilters(filterKey)
        const nextFilters = { ...baseFilters, ...updates }

        if (shouldPersist) {
          persistFilterState(filterKey, nextFilters)
        }

        return { key: filterKey, filters: nextFilters }
      })
    },
    [filterKey, getInitialFilters, shouldPersist]
  )

  const updateSort = useCallback(
    (newSort: TaskSort) => {
      setSortState({ key: sortKey, sort: newSort })
      if (shouldPersist) {
        persistSortState(sortKey, newSort)
      }
    },
    [shouldPersist, sortKey]
  )

  const clearFilters = useCallback(() => {
    setFilterState(() => {
      if (shouldPersist) {
        persistFilterState(filterKey, defaultFilters)
      }

      return { key: filterKey, filters: defaultFilters }
    })
  }, [filterKey, shouldPersist])

  const isActive = useMemo(() => hasActiveFilters(filters), [filters])

  return {
    filters,
    sort,
    updateFilters,
    updateSort,
    clearFilters,
    hasActiveFilters: isActive
  }
}

// ============================================================================
// FILTERED TASKS HOOK
// ============================================================================

interface UseFilteredTasksOptions {
  tasks: Task[]
  filters: TaskFilters
  sort: TaskSort
  projects: Project[]
  /** Needed when the filters narrow by folder or note. */
  noteIndex?: TaskNoteIndex
  searchDebounceMs?: number
}

interface UseFilteredTasksReturn {
  filteredTasks: Task[]
  /** Ancestors shown only as context for a deeper match. */
  contextIds: ReadonlySet<string>
  totalCount: number
  filteredCount: number
}

/**
 * Hook to apply filters and sort to tasks with memoization
 */
export const useFilteredAndSortedTasks = ({
  tasks,
  filters,
  sort,
  projects,
  noteIndex,
  searchDebounceMs = 150
}: UseFilteredTasksOptions): UseFilteredTasksReturn => {
  // Debounce search query
  const debouncedSearch = useDebouncedValue(filters.search, searchDebounceMs)

  // Create filters with debounced search
  const filtersWithDebouncedSearch = useMemo(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch]
  )

  // Apply filters and sort
  const { tasks: filteredTasks, contextIds } = useMemo(
    () =>
      applyFiltersAndSortWithContext(
        tasks,
        filtersWithDebouncedSearch,
        sort,
        projects,
        // oxlint-disable-next-line react/purity -- wall-clock read is intentional; recomputed only when memo inputs change
        new Date(),
        noteIndex
      ),
    [tasks, filtersWithDebouncedSearch, sort, projects, noteIndex]
  )

  return {
    filteredTasks,
    contextIds,
    totalCount: tasks.length,
    filteredCount: filteredTasks.length
  }
}

// ============================================================================
// SAVED FILTERS HOOK
// ============================================================================

interface UseSavedFiltersReturn {
  savedFilters: SavedFilter[]
  isLoading: boolean
  /** Resolves true once the write lands; a failure has already been toasted. */
  saveFilter: (name: string, filters: TaskFilters, sort?: TaskSort) => Promise<boolean>
  /** Resolves true once the write lands; a failure has already been toasted. */
  deleteFilter: (id: string) => Promise<boolean>
  updateFilter: (id: string, updates: Partial<SavedFilter>) => void
  toggleStar: (id: string) => void
}

/**
 * Convert DB saved filter to frontend format
 */
export function dbToFrontendFilter(dbFilter: DbSavedFilter): SavedFilter {
  const config = dbFilter.config

  // Convert DueDateFilter dates from string to Date if custom
  const dueDate: DueDateFilter = {
    type: config.filters.dueDate.type,
    customStart: config.filters.dueDate.customStart
      ? new Date(config.filters.dueDate.customStart)
      : null,
    customEnd: config.filters.dueDate.customEnd ? new Date(config.filters.dueDate.customEnd) : null
  }

  return {
    id: dbFilter.id,
    name: dbFilter.name,
    filters: {
      search: config.filters.search,
      projectIds: config.filters.projectIds,
      priorities: config.filters.priorities,
      // Old saved-filter rows predate the `tags` field. The read path (main
      // process) casts the JSON column instead of parsing it through
      // TaskFiltersSchema, so no default is applied — backfill it here,
      // mirroring readPersistedFilterState's localStorage merge.
      tags: config.filters.tags ?? [],
      dueDate,
      statusIds: config.filters.statusIds,
      completion: config.filters.completion,
      repeatType: config.filters.repeatType,
      hasTime: config.filters.hasTime,
      // Absent on rows written before the location filter existed.
      folderPaths: config.filters.folderPaths ?? [],
      noteIds: config.filters.noteIds ?? [],
      // Beside `config`, not in it (docs/protocol §13.7.14).
      expression: dbFilter.expression ?? null
    },
    sort: config.sort
      ? {
          field: config.sort.field,
          direction: config.sort.direction
        }
      : undefined,
    starred: config.starred ?? false,
    createdAt: new Date(dbFilter.createdAt)
  }
}

/**
 * Convert frontend filter to DB format. `expression` is left out: it is stored
 * beside `config` as `SavedFilter.expression`.
 */
export function frontendToDbConfig(
  filters: TaskFilters,
  sort?: TaskSort,
  starred?: boolean
): SavedFilterConfig {
  return {
    filters: {
      search: filters.search,
      projectIds: filters.projectIds,
      priorities: filters.priorities,
      tags: filters.tags,
      dueDate: {
        type: filters.dueDate.type,
        customStart: filters.dueDate.customStart?.toISOString() ?? null,
        customEnd: filters.dueDate.customEnd?.toISOString() ?? null
      },
      statusIds: filters.statusIds,
      completion: filters.completion,
      repeatType: filters.repeatType,
      hasTime: filters.hasTime,
      // Written even when empty so a cleared location is an explicit value, not a
      // missing key that a merging reader (the iOS core) would fill from the old row.
      folderPaths: filters.folderPaths ?? [],
      noteIds: filters.noteIds ?? []
    },
    sort: sort
      ? {
          field: sort.field,
          direction: sort.direction
        }
      : undefined,
    starred
  }
}

/**
 * Hook to manage saved filter combinations
 * Uses database storage via savedFiltersService
 */
export const useSavedFilters = (): UseSavedFiltersReturn => {
  const [savedFilters, setSavedFilters] = useState<SavedFilter[] | undefined>(undefined)
  const { t } = useT('errors')

  // Local commands send the saved-filter events; a filter another device created, edited or
  // deleted arrives only as a synced `filter` page, which names ids, so the list is read again.
  useEffect(() => {
    let isCancelled = false
    let latestRead = 0
    let readsInFlight = 0

    const loadFilters = async (): Promise<void> => {
      const read = ++latestRead
      readsInFlight += 1
      try {
        const response = await savedFiltersService.list()
        if (!isCancelled && read === latestRead) {
          setSavedFilters(response.savedFilters.map(dbToFrontendFilter))
        }
      } catch (error) {
        log.error('Failed to load saved filters from DB:', error)
        // Fallback to localStorage for backwards compatibility, only before the first list.
        if (!isCancelled && read === latestRead) {
          setSavedFilters((prev) => prev ?? loadSavedFilters())
        }
      } finally {
        readsInFlight -= 1
      }
    }

    // A read started before a local change may miss it and would then drop it from the list.
    const rereadIfStale = (): void => {
      if (readsInFlight > 0) void loadFilters()
    }

    void loadFilters()

    const unsubCreated = onSavedFilterCreated((event) => {
      const frontendFilter = dbToFrontendFilter(event.savedFilter)
      setSavedFilters((prev) => [
        ...(prev ?? []).filter((f) => f.id !== frontendFilter.id),
        frontendFilter
      ])
      rereadIfStale()
    })

    const unsubUpdated = onSavedFilterUpdated((event) => {
      const frontendFilter = dbToFrontendFilter(event.savedFilter)
      setSavedFilters((prev) => (prev ?? []).map((f) => (f.id === event.id ? frontendFilter : f)))
      rereadIfStale()
    })

    const unsubDeleted = onSavedFilterDeleted((event) => {
      setSavedFilters((prev) => (prev ?? []).filter((f) => f.id !== event.id))
      rereadIfStale()
    })

    // A page sync sent before this listener went live names nobody, so it reads again then.
    const unsubSynced = onSyncedRecords(
      ['filter'],
      () => void loadFilters(),
      () => void loadFilters()
    )

    return () => {
      isCancelled = true
      unsubCreated()
      unsubUpdated()
      unsubDeleted()
      unsubSynced()
    }
  }, [])

  const saveFilter = useCallback(
    async (name: string, filters: TaskFilters, sort?: TaskSort): Promise<boolean> => {
      try {
        const config = frontendToDbConfig(filters, sort)
        await savedFiltersService.create({ name, config, expression: filters.expression ?? null })
        // Event subscription will update state
        return true
      } catch (error) {
        log.error('Failed to save filter:', error)
        toast.error(extractErrorMessage(error, t('generic.somethingWentWrong')))
        return false
      }
    },
    [t]
  )

  const deleteFilter = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        await savedFiltersService.delete(id)
        // Event subscription will update state
        return true
      } catch (error) {
        log.error('Failed to delete filter:', error)
        toast.error(extractErrorMessage(error, t('generic.somethingWentWrong')))
        return false
      }
    },
    [t]
  )

  const updateFilter = useCallback(
    (id: string, updates: Partial<SavedFilter>): void => {
      void (async () => {
        try {
          const updateInput: SavedFilterUpdateInput = { id }
          if (updates.name) updateInput.name = updates.name
          if (updates.filters || updates.sort) {
            // Get current filter to merge updates
            const current = savedFilters?.find((f) => f.id === id)
            if (current) {
              const filters = updates.filters ?? current.filters
              updateInput.config = frontendToDbConfig(filters, updates.sort ?? current.sort)
              updateInput.expression = filters.expression ?? null
            }
          }
          await savedFiltersService.update(updateInput)
          // Event subscription will update state
        } catch (error) {
          log.error('Failed to update filter:', error)
          toast.error(extractErrorMessage(error, t('generic.somethingWentWrong')))
        }
      })()
    },
    [savedFilters, t]
  )

  const toggleStar = useCallback(
    (id: string): void => {
      const current = savedFilters?.find((f) => f.id === id)
      if (!current) return

      const newStarred = !current.starred

      setSavedFilters((prev) =>
        (prev ?? []).map((f) => (f.id === id ? { ...f, starred: newStarred } : f))
      )

      void (async () => {
        try {
          // Only the flag: rebuilding the config from what this build knows
          // would drop keys a newer build wrote (docs/protocol §13.7.14).
          await savedFiltersService.update({ id, starred: newStarred })
        } catch (error) {
          log.error('Failed to toggle star:', error)
          setSavedFilters((prev) =>
            (prev ?? []).map((f) => (f.id === id ? { ...f, starred: current.starred } : f))
          )
        }
      })()
    },
    [savedFilters]
  )

  return {
    savedFilters: savedFilters ?? [],
    isLoading: savedFilters === undefined,
    saveFilter,
    deleteFilter,
    updateFilter,
    toggleStar
  }
}
