/**
 * useTaskFilters Hook Tests (T687)
 * Tests for filter state management, persistence, and task filtering.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import {
  useFilterState,
  useFilteredAndSortedTasks,
  useSavedFilters,
  useDebouncedValue,
  dbToFrontendFilter,
  frontendToDbConfig,
  readPersistedFilterState,
  loadSavedFilters,
  FILTERS_STORAGE_KEY,
  SAVED_FILTERS_KEY
} from './use-task-filters'
import { defaultFilters, defaultSort } from '@/data/tasks-data'
import type { Task } from '@/data/task-model'
import type { Project, TaskFilters, TaskSort } from '@/data/tasks-data'
import { TaskFiltersSchema } from '@memry/contracts/saved-filters-api'

// ============================================================================
// Mocks
// ============================================================================

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {}
  return {
    getItem: vi.fn((key: string) => store[key] || null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key]
    }),
    clear: vi.fn(() => {
      store = {}
    }),
    get store() {
      return store
    }
  }
})()

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock
})

const savedFilterEvents = vi.hoisted(() => ({
  created: [] as Array<(event: { savedFilter: any }) => void>,
  updated: [] as Array<(event: { id: string; savedFilter: any }) => void>,
  deleted: [] as Array<(event: { id: string }) => void>,
  unsubCreated: vi.fn(),
  unsubUpdated: vi.fn(),
  unsubDeleted: vi.fn()
}))

// Mock savedFiltersService
vi.mock('@/services/saved-filters-service', () => ({
  savedFiltersService: {
    list: vi.fn().mockResolvedValue({ savedFilters: [], total: 0, hasMore: false }),
    create: vi.fn().mockResolvedValue({ success: true }),
    update: vi.fn().mockResolvedValue({ success: true }),
    delete: vi.fn().mockResolvedValue({ success: true })
  },
  onSavedFilterCreated: vi.fn((callback) => {
    savedFilterEvents.created.push(callback)
    return savedFilterEvents.unsubCreated
  }),
  onSavedFilterUpdated: vi.fn((callback) => {
    savedFilterEvents.updated.push(callback)
    return savedFilterEvents.unsubUpdated
  }),
  onSavedFilterDeleted: vi.fn((callback) => {
    savedFilterEvents.deleted.push(callback)
    return savedFilterEvents.unsubDeleted
  })
}))

const syncedRecords = vi.hoisted(() => ({
  subscriptions: [] as Array<{
    types: readonly string[] | 'all'
    callback: (items: Array<{ type: string; itemId: string }>) => void
    onListening?: () => void
  }>,
  unsubscribe: vi.fn()
}))

vi.mock('@/services/sync-service', () => ({
  onSyncedRecords: vi.fn((types, callback, onListening) => {
    syncedRecords.subscriptions.push({ types, callback, onListening })
    return syncedRecords.unsubscribe
  })
}))

// Mock applyFiltersAndSortWithContext
vi.mock('@/lib/task-utils', () => ({
  applyFiltersAndSortWithContext: vi.fn((tasks: Task[]) => ({ tasks, contextIds: new Set() })),
  hasActiveFilters: vi.fn((filters: TaskFilters) => {
    return (
      filters.search !== '' ||
      filters.projectIds.length > 0 ||
      filters.priorities.length > 0 ||
      filters.statusIds.length > 0
    )
  })
}))

import { applyFiltersAndSortWithContext } from '@/lib/task-utils'

// ============================================================================
// Test Data
// ============================================================================

const createMockTask = (overrides: Partial<Task> = {}): Task => ({
  id: `task-${Math.random().toString(36).slice(2)}`,
  title: 'Test Task',
  description: '',
  dueDate: null,
  dueTime: null,
  priority: 'none',
  projectId: 'project-1',
  statusId: 'status-1',
  position: 0,
  repeatConfig: null,
  completedAt: null,
  archivedAt: null,
  parentId: null,
  createdAt: new Date(),
  tags: [],
  linkedNoteIds: [],
  ...overrides
})

const createMockProject = (overrides: Partial<Project> = {}): Project => ({
  id: `project-${Math.random().toString(36).slice(2)}`,
  name: 'Test Project',
  icon: '📁',
  color: '#6366f1',
  position: 0,
  isArchived: false,
  statuses: [
    { id: 'status-1', name: 'To Do', color: '#gray', type: 'todo', isDefault: true, position: 0 },
    { id: 'status-2', name: 'Done', color: '#green', type: 'done', isDefault: false, position: 1 }
  ],
  ...overrides
})

const createDbSavedFilter = (
  overrides: Partial<{
    id: string
    name: string
    filters: TaskFilters
    sort: TaskSort
    starred: boolean
  }> = {}
) => {
  const filters = overrides.filters ?? defaultFilters
  return {
    id: overrides.id ?? 'filter-1',
    name: overrides.name ?? 'My Filter',
    config: {
      filters: {
        search: filters.search,
        projectIds: filters.projectIds,
        priorities: filters.priorities,
        dueDate: {
          type: filters.dueDate.type,
          customStart: filters.dueDate.customStart?.toISOString() ?? null,
          customEnd: filters.dueDate.customEnd?.toISOString() ?? null
        },
        statusIds: filters.statusIds,
        completion: filters.completion,
        repeatType: filters.repeatType,
        hasTime: filters.hasTime
      },
      sort: overrides.sort,
      starred: overrides.starred
    },
    createdAt: new Date().toISOString(),
    position: 0
  }
}

// ============================================================================
// useDebouncedValue Tests
// ============================================================================

describe('useDebouncedValue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should return initial value immediately', () => {
    const { result } = renderHook(() => useDebouncedValue('initial', 300))

    expect(result.current).toBe('initial')
  })

  it('should debounce value updates', () => {
    const { result, rerender } = renderHook(({ value }) => useDebouncedValue(value, 300), {
      initialProps: { value: 'initial' }
    })

    expect(result.current).toBe('initial')

    // Update value
    rerender({ value: 'updated' })

    // Should still be initial before debounce
    expect(result.current).toBe('initial')

    // Advance timer
    void act(() => vi.advanceTimersByTime(300))

    expect(result.current).toBe('updated')
  })

  it('should reset timer on rapid changes', () => {
    const { result, rerender } = renderHook(({ value }) => useDebouncedValue(value, 300), {
      initialProps: { value: 'v1' }
    })

    rerender({ value: 'v2' })
    void act(() => vi.advanceTimersByTime(100))

    rerender({ value: 'v3' })
    void act(() => vi.advanceTimersByTime(100))

    rerender({ value: 'v4' })

    // Still at initial after 200ms because timer keeps resetting
    expect(result.current).toBe('v1')

    // Complete the debounce
    void act(() => vi.advanceTimersByTime(300))

    expect(result.current).toBe('v4')
  })
})

// ============================================================================
// useFilterState Tests
// ============================================================================

describe('useFilterState', () => {
  beforeEach(() => {
    localStorageMock.clear()
    vi.clearAllMocks()
    localStorageMock.setItem.mockImplementation((key: string, value: string) => {
      localStorageMock.store[key] = value
    })
  })

  const defaultOptions = {
    selectedType: 'project',
    selectedId: 'project-1',
    activeView: 'all'
  }

  describe('initial state', () => {
    it('should initialize with default filters', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      expect(result.current.filters).toEqual(defaultFilters)
      expect(result.current.sort).toEqual(defaultSort)
    })

    it('should load persisted filters on mount', () => {
      const filterKey = 'project-project-1'
      const persistedFilters = {
        ...defaultFilters,
        search: 'persisted search'
      }
      localStorageMock.setItem(
        'taskFilters',
        JSON.stringify({
          [filterKey]: {
            filters: persistedFilters,
            lastUpdated: new Date().toISOString()
          }
        })
      )

      const { result } = renderHook(() => useFilterState(defaultOptions))

      expect(result.current.filters.search).toBe('persisted search')
    })

    it('should not load persisted filters when persistence is disabled', () => {
      const filterKey = 'project-project-1'
      localStorageMock.setItem(
        'taskFilters',
        JSON.stringify({
          [filterKey]: {
            filters: { ...defaultFilters, search: 'persisted' },
            lastUpdated: new Date().toISOString()
          }
        })
      )

      const { result } = renderHook(() =>
        useFilterState({ ...defaultOptions, persistFilters: false })
      )

      expect(result.current.filters.search).toBe('')
    })

    it('falls back when persisted JSON is corrupt and keeps state when writes fail', () => {
      localStorageMock.setItem('taskFilters', '{bad')
      localStorageMock.setItem('taskSortPrefs', '{bad')

      const { result } = renderHook(() => useFilterState(defaultOptions))

      expect(result.current.filters).toEqual(defaultFilters)
      expect(result.current.sort).toEqual(defaultSort)

      localStorageMock.setItem.mockImplementationOnce(() => {
        throw new Error('quota')
      })
      act(() => {
        result.current.updateFilters({ search: 'still updates state' })
      })
      expect(result.current.filters.search).toBe('still updates state')

      localStorageMock.setItem.mockImplementationOnce(() => {
        throw new Error('quota')
      })
      act(() => {
        result.current.updateSort({ field: 'priority', direction: 'desc' })
      })
      expect(result.current.sort).toEqual({ field: 'priority', direction: 'desc' })
    })
  })

  describe('updateFilters', () => {
    it('should update specific filter property', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      act(() => {
        result.current.updateFilters({ search: 'test query' })
      })

      expect(result.current.filters.search).toBe('test query')
    })

    it('should preserve other filter properties', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      act(() => {
        result.current.updateFilters({ priorities: ['high'] })
        result.current.updateFilters({ search: 'test' })
      })

      expect(result.current.filters.priorities).toEqual(['high'])
      expect(result.current.filters.search).toBe('test')
    })

    it('should persist filters to localStorage', async () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      act(() => {
        result.current.updateFilters({ search: 'persisted query' })
      })

      await waitFor(() => {
        expect(localStorageMock.setItem).toHaveBeenCalled()
      })

      const stored = JSON.parse(localStorageMock.store['taskFilters'])
      expect(stored['project-project-1'].filters.search).toBe('persisted query')
    })
  })

  describe('updateSort', () => {
    it('should update sort configuration', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      const newSort: TaskSort = { field: 'priority', direction: 'desc' }
      act(() => {
        result.current.updateSort(newSort)
      })

      expect(result.current.sort).toEqual(newSort)
    })
  })

  describe('clearFilters', () => {
    it('should reset filters to defaults', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      // Set some filters
      act(() => {
        result.current.updateFilters({
          search: 'query',
          priorities: ['high', 'medium']
        })
      })

      expect(result.current.filters.search).toBe('query')

      // Clear filters
      act(() => {
        result.current.clearFilters()
      })

      expect(result.current.filters).toEqual(defaultFilters)
    })
  })

  describe('hasActiveFilters', () => {
    it('should be false with default filters', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      expect(result.current.hasActiveFilters).toBe(false)
    })

    it('should be true when search is set', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      act(() => {
        result.current.updateFilters({ search: 'query' })
      })

      expect(result.current.hasActiveFilters).toBe(true)
    })

    it('should be true when priorities are set', () => {
      const { result } = renderHook(() => useFilterState(defaultOptions))

      act(() => {
        result.current.updateFilters({ priorities: ['high'] })
      })

      expect(result.current.hasActiveFilters).toBe(true)
    })
  })

  describe('view key changes', () => {
    it('should reload filters when project changes', async () => {
      // #given — two projects with persisted filters (shared filterKey, no view suffix)
      localStorageMock.setItem(
        'taskFilters',
        JSON.stringify({
          'project-project-1': {
            filters: { ...defaultFilters, search: 'project-1-search' },
            lastUpdated: new Date().toISOString()
          },
          'project-project-2': {
            filters: { ...defaultFilters, search: 'project-2-search' },
            lastUpdated: new Date().toISOString()
          }
        })
      )

      // #when — start on project-1
      const { result, rerender } = renderHook((props) => useFilterState(props), {
        initialProps: { ...defaultOptions, selectedId: 'project-1' }
      })

      expect(result.current.filters.search).toBe('project-1-search')

      // #when — switch to project-2
      rerender({ ...defaultOptions, selectedId: 'project-2' })

      // #then — loads project-2 filters
      await waitFor(() => {
        expect(result.current.filters.search).toBe('project-2-search')
      })
    })

    it('should use status sort as default for kanban view when no persisted state', () => {
      // #given — no persisted sort state for kanban view
      const { result } = renderHook(() =>
        useFilterState({ ...defaultOptions, activeView: 'kanban' })
      )

      // #then — kanban defaults to status/asc, not dueDate/asc
      expect(result.current.sort).toEqual({ field: 'status', direction: 'asc' })
    })

    it('should preserve persisted kanban sort when switching back to kanban', async () => {
      // #given — kanban view has persisted sort (sortKey includes view)
      const kanbanSortKey = 'project-project-1-kanban'
      const kanbanSort: TaskSort = { field: 'priority', direction: 'desc' }
      localStorageMock.setItem(
        'taskSortPrefs',
        JSON.stringify({
          [kanbanSortKey]: {
            sort: kanbanSort,
            lastUpdated: new Date().toISOString()
          }
        })
      )

      // #when — render with kanban view
      const { result } = renderHook(() =>
        useFilterState({ ...defaultOptions, activeView: 'kanban' })
      )

      // #then — uses persisted sort, not the kanban default
      expect(result.current.sort).toEqual(kanbanSort)
    })

    it('should preserve each view sort independently when switching list→kanban→list', async () => {
      // #given — list and kanban have separate persisted sorts
      const listSort: TaskSort = { field: 'priority', direction: 'desc' }
      const kanbanSort: TaskSort = { field: 'status', direction: 'asc' }

      localStorageMock.setItem(
        'taskSortPrefs',
        JSON.stringify({
          'project-project-1-list': {
            sort: listSort,
            lastUpdated: new Date().toISOString()
          },
          'project-project-1-kanban': {
            sort: kanbanSort,
            lastUpdated: new Date().toISOString()
          }
        })
      )

      // #given — shared filters across views
      localStorageMock.setItem(
        'taskFilters',
        JSON.stringify({
          'project-project-1': {
            filters: { ...defaultFilters, search: 'shared-search' },
            lastUpdated: new Date().toISOString()
          }
        })
      )

      // #when — start on list
      const { result, rerender } = renderHook((props) => useFilterState(props), {
        initialProps: { ...defaultOptions, activeView: 'list' }
      })

      expect(result.current.sort).toEqual(listSort)
      expect(result.current.filters.search).toBe('shared-search')

      // #when — switch to kanban
      rerender({ ...defaultOptions, activeView: 'kanban' })

      await waitFor(() => {
        expect(result.current.sort).toEqual(kanbanSort)
      })
      // filters stay the same since filterKey didn't change
      expect(result.current.filters.search).toBe('shared-search')

      // #when — switch back to list
      rerender({ ...defaultOptions, activeView: 'list' })

      await waitFor(() => {
        expect(result.current.sort).toEqual(listSort)
      })
      expect(result.current.filters.search).toBe('shared-search')
    })

    it('should preserve filters when switching between list and kanban views', async () => {
      // #given — filters set in list view
      const { result, rerender } = renderHook((props) => useFilterState(props), {
        initialProps: { ...defaultOptions, activeView: 'list' }
      })

      act(() => {
        result.current.updateFilters({ priorities: ['high'], search: 'urgent' })
      })

      expect(result.current.filters.priorities).toEqual(['high'])
      expect(result.current.filters.search).toBe('urgent')

      // #when — switch to kanban
      rerender({ ...defaultOptions, activeView: 'kanban' })

      // #then — filters carry over (filterKey is view-agnostic)
      await waitFor(() => {
        expect(result.current.filters.priorities).toEqual(['high'])
        expect(result.current.filters.search).toBe('urgent')
      })

      // #when — switch back to list
      rerender({ ...defaultOptions, activeView: 'list' })

      // #then — filters still there
      await waitFor(() => {
        expect(result.current.filters.priorities).toEqual(['high'])
        expect(result.current.filters.search).toBe('urgent')
      })
    })

    it('should use view-specific sort defaults when no persisted sort exists', () => {
      // #given — no persisted sort state at all
      // #when — render kanban
      const { result: kanbanResult } = renderHook(() =>
        useFilterState({ ...defaultOptions, activeView: 'kanban' })
      )

      // #then — kanban defaults to status/asc
      expect(kanbanResult.current.sort).toEqual({ field: 'status', direction: 'asc' })

      // #when — render list
      const { result: listResult } = renderHook(() =>
        useFilterState({ ...defaultOptions, activeView: 'list' })
      )

      // #then — list defaults to dueDate/asc
      expect(listResult.current.sort).toEqual(defaultSort)
    })

    it('should persist sort independently per view while sharing filters', async () => {
      // #given — render in list view, set custom filter and sort
      const { result, rerender } = renderHook((props) => useFilterState(props), {
        initialProps: { ...defaultOptions, activeView: 'list' }
      })

      act(() => {
        result.current.updateFilters({ priorities: ['medium'] })
        result.current.updateSort({ field: 'priority', direction: 'desc' })
      })

      // wait for persist effects
      await waitFor(() => {
        expect(localStorageMock.setItem).toHaveBeenCalled()
      })

      // #then — filters stored under shared key, sort under view-specific key
      const filterStore = JSON.parse(localStorageMock.store['taskFilters'])
      const sortStore = JSON.parse(localStorageMock.store['taskSortPrefs'])

      expect(filterStore['project-project-1'].filters.priorities).toEqual(['medium'])
      expect(sortStore['project-project-1-list'].sort).toEqual({
        field: 'priority',
        direction: 'desc'
      })

      // #when — switch to kanban
      rerender({ ...defaultOptions, activeView: 'kanban' })

      // #then — filter carries over, sort is kanban default
      await waitFor(() => {
        expect(result.current.filters.priorities).toEqual(['medium'])
        expect(result.current.sort).toEqual({ field: 'status', direction: 'asc' })
      })
    })

    it('should reset only sort (not filters) when switching to a view with no persisted sort', async () => {
      // #given — list has persisted sort, kanban has none
      localStorageMock.setItem(
        'taskSortPrefs',
        JSON.stringify({
          'project-project-1-list': {
            sort: { field: 'priority', direction: 'desc' },
            lastUpdated: new Date().toISOString()
          }
        })
      )
      localStorageMock.setItem(
        'taskFilters',
        JSON.stringify({
          'project-project-1': {
            filters: { ...defaultFilters, search: 'important' },
            lastUpdated: new Date().toISOString()
          }
        })
      )

      // #when — start on list
      const { result, rerender } = renderHook((props) => useFilterState(props), {
        initialProps: { ...defaultOptions, activeView: 'list' }
      })

      expect(result.current.sort).toEqual({ field: 'priority', direction: 'desc' })
      expect(result.current.filters.search).toBe('important')

      // #when — switch to kanban (no persisted sort)
      rerender({ ...defaultOptions, activeView: 'kanban' })

      // #then — sort resets to kanban default, filters stay
      await waitFor(() => {
        expect(result.current.sort).toEqual({ field: 'status', direction: 'asc' })
        expect(result.current.filters.search).toBe('important')
      })
    })
  })
})

// ============================================================================
// useFilteredAndSortedTasks Tests
// ============================================================================

describe('useFilteredAndSortedTasks', () => {
  const mockTasks = [
    createMockTask({ id: 'task-1', title: 'Task 1' }),
    createMockTask({ id: 'task-2', title: 'Task 2' }),
    createMockTask({ id: 'task-3', title: 'Task 3' })
  ]

  const mockProjects = [createMockProject({ id: 'project-1' })]

  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    // Default mock returns all tasks
    vi.mocked(applyFiltersAndSortWithContext).mockImplementation((tasks) => ({
      tasks,
      contextIds: new Set()
    }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should return all tasks with default filters', () => {
    const { result } = renderHook(() =>
      useFilteredAndSortedTasks({
        tasks: mockTasks,
        filters: defaultFilters,
        sort: defaultSort,
        projects: mockProjects
      })
    )

    expect(result.current.filteredTasks).toHaveLength(3)
    expect(result.current.totalCount).toBe(3)
    expect(result.current.filteredCount).toBe(3)
  })

  it('should debounce search filter', () => {
    const { rerender } = renderHook(
      ({ filters }) =>
        useFilteredAndSortedTasks({
          tasks: mockTasks,
          filters,
          sort: defaultSort,
          projects: mockProjects,
          searchDebounceMs: 150
        }),
      { initialProps: { filters: defaultFilters } }
    )

    expect(applyFiltersAndSortWithContext).toHaveBeenCalledWith(
      mockTasks,
      expect.objectContaining({ search: '' }),
      defaultSort,
      mockProjects,
      expect.any(Date),
      undefined
    )

    rerender({ filters: { ...defaultFilters, search: 'query' } })

    const callCountBeforeDebounce = vi.mocked(applyFiltersAndSortWithContext).mock.calls.length
    void act(() => vi.advanceTimersByTime(100))
    expect(vi.mocked(applyFiltersAndSortWithContext).mock.calls.length).toBe(
      callCountBeforeDebounce
    )

    void act(() => vi.advanceTimersByTime(100))

    expect(applyFiltersAndSortWithContext).toHaveBeenCalledWith(
      mockTasks,
      expect.objectContaining({ search: 'query' }),
      defaultSort,
      mockProjects,
      expect.any(Date),
      undefined
    )
  })

  it('should update counts when tasks change', () => {
    vi.mocked(applyFiltersAndSortWithContext).mockImplementation((tasks) => ({
      tasks: tasks.slice(0, 2),
      contextIds: new Set()
    }))

    const { result } = renderHook(() =>
      useFilteredAndSortedTasks({
        tasks: mockTasks,
        filters: { ...defaultFilters, search: 'filter' },
        sort: defaultSort,
        projects: mockProjects
      })
    )

    // Wait for debounce
    act(() => {
      vi.advanceTimersByTime(200)
    })

    expect(result.current.totalCount).toBe(3)
    expect(result.current.filteredCount).toBe(2)
  })

  it('should recompute when filters change', () => {
    const { rerender } = renderHook(
      ({ filters }) =>
        useFilteredAndSortedTasks({
          tasks: mockTasks,
          filters,
          sort: defaultSort,
          projects: mockProjects
        }),
      { initialProps: { filters: defaultFilters } }
    )

    const initialCallCount = vi.mocked(applyFiltersAndSortWithContext).mock.calls.length

    rerender({ filters: { ...defaultFilters, priorities: ['high'] } })

    expect(vi.mocked(applyFiltersAndSortWithContext).mock.calls.length).toBeGreaterThan(
      initialCallCount
    )
  })
})

// ============================================================================
// useSavedFilters Tests
// ============================================================================

describe('useSavedFilters', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorageMock.clear()
    savedFilterEvents.created.length = 0
    savedFilterEvents.updated.length = 0
    savedFilterEvents.deleted.length = 0
    syncedRecords.subscriptions.length = 0
  })

  const listPage = (filters: ReturnType<typeof createDbSavedFilter>[]) => ({
    savedFilters: filters,
    total: filters.length,
    hasMore: false
  })

  const deferred = <T>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => {
      resolve = done
    })
    return { promise, resolve }
  }

  it('re-reads the list when sync pulls a saved filter from another device', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue(
      listPage([createDbSavedFilter({ id: 'local', name: 'Local' })])
    )
    const { result } = renderHook(() => useSavedFilters())
    await waitFor(() => expect(result.current.savedFilters.map((f) => f.id)).toEqual(['local']))

    const subscription = syncedRecords.subscriptions.find(
      (s) => s.types !== 'all' && s.types.includes('filter')
    )
    expect(subscription).toBeDefined()
    const callsBefore = vi.mocked(savedFiltersService.list).mock.calls.length
    vi.mocked(savedFiltersService.list).mockResolvedValue(
      listPage([createDbSavedFilter({ id: 'remote', name: 'Remote' })])
    )

    act(() => {
      subscription?.callback([{ type: 'filter', itemId: 'remote' }])
    })

    await waitFor(() => expect(result.current.savedFilters.map((f) => f.id)).toEqual(['remote']))
    expect(vi.mocked(savedFiltersService.list).mock.calls.length).toBe(callsBefore + 1)
  })

  it('re-reads the list once the synced-records listener goes live', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue(listPage([]))
    const { result } = renderHook(() => useSavedFilters())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    vi.mocked(savedFiltersService.list).mockResolvedValue(
      listPage([createDbSavedFilter({ id: 'pulled-before-listen' })])
    )
    act(() => {
      syncedRecords.subscriptions[0]?.onListening?.()
    })

    await waitFor(() =>
      expect(result.current.savedFilters.map((f) => f.id)).toEqual(['pulled-before-listen'])
    )
  })

  it('keeps the newest read when an older list read resolves last', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue(listPage([]))
    const { result } = renderHook(() => useSavedFilters())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const older = deferred<ReturnType<typeof listPage>>()
    const newer = deferred<ReturnType<typeof listPage>>()
    vi.mocked(savedFiltersService.list)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    const { callback } = syncedRecords.subscriptions[0]
    act(() => callback([{ type: 'filter', itemId: 'a' }]))
    act(() => callback([{ type: 'filter', itemId: 'b' }]))

    await act(async () => newer.resolve(listPage([createDbSavedFilter({ id: 'newer' })])))
    await act(async () => older.resolve(listPage([createDbSavedFilter({ id: 'older' })])))

    expect(result.current.savedFilters.map((f) => f.id)).toEqual(['newer'])
  })

  it('keeps a locally created filter that a list read started before it misses', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue(listPage([]))
    const { result } = renderHook(() => useSavedFilters())
    await waitFor(() => expect(result.current.isLoading).toBe(false))

    const stale = deferred<ReturnType<typeof listPage>>()
    vi.mocked(savedFiltersService.list)
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValue(listPage([createDbSavedFilter({ id: 'created' })]))
    act(() => syncedRecords.subscriptions[0].callback([{ type: 'filter', itemId: 'x' }]))
    act(() => {
      savedFilterEvents.created[0]({ savedFilter: createDbSavedFilter({ id: 'created' }) })
    })
    await act(async () => stale.resolve(listPage([])))

    await waitFor(() => expect(result.current.savedFilters.map((f) => f.id)).toEqual(['created']))
  })

  it('lists a created filter once when a re-read already holds it', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue(
      listPage([createDbSavedFilter({ id: 'created' })])
    )
    const { result } = renderHook(() => useSavedFilters())
    await waitFor(() => expect(result.current.savedFilters.map((f) => f.id)).toEqual(['created']))

    act(() => {
      savedFilterEvents.created[0]({ savedFilter: createDbSavedFilter({ id: 'created' }) })
    })

    expect(result.current.savedFilters.map((f) => f.id)).toEqual(['created'])
  })

  it('keeps the current list when a re-read fails', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue(
      listPage([createDbSavedFilter({ id: 'kept' })])
    )
    const { result } = renderHook(() => useSavedFilters())
    await waitFor(() => expect(result.current.savedFilters.map((f) => f.id)).toEqual(['kept']))

    vi.mocked(savedFiltersService.list).mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      syncedRecords.subscriptions[0].callback([{ type: 'filter', itemId: 'kept' }])
    })

    await waitFor(() =>
      expect(vi.mocked(savedFiltersService.list).mock.calls.length).toBeGreaterThan(1)
    )
    expect(result.current.savedFilters.map((f) => f.id)).toEqual(['kept'])
  })

  it('should load saved filters on mount', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue({
      savedFilters: [
        {
          id: 'filter-1',
          name: 'My Filter',
          config: {
            filters: {
              search: 'test',
              projectIds: [],
              priorities: [],
              dueDate: { type: 'all', customStart: null, customEnd: null },
              statusIds: [],
              completion: 'all',
              repeatType: 'all',
              hasTime: 'all'
            }
          },
          createdAt: new Date().toISOString(),
          position: 0
        }
      ],
      total: 1,
      hasMore: false
    })

    const { result } = renderHook(() => useSavedFilters())

    expect(result.current.isLoading).toBe(true)

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    expect(result.current.savedFilters).toHaveLength(1)
    expect(result.current.savedFilters[0].name).toBe('My Filter')
  })

  it('should handle load errors gracefully', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockRejectedValue(new Error('Load failed'))

    const { result } = renderHook(() => useSavedFilters())

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    // Should fallback to empty array
    expect(result.current.savedFilters).toEqual([])
  })

  it('should save filter', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')

    const { result } = renderHook(() => useSavedFilters())

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    await act(async () => {
      await result.current.saveFilter('New Filter', defaultFilters)
    })

    expect(savedFiltersService.create).toHaveBeenCalledWith({
      name: 'New Filter',
      config: expect.objectContaining({
        filters: expect.any(Object)
      }),
      expression: null
    })
  })

  it('should delete filter', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')

    const { result } = renderHook(() => useSavedFilters())

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    await act(async () => {
      await result.current.deleteFilter('filter-1')
    })

    expect(savedFiltersService.delete).toHaveBeenCalledWith('filter-1')
  })

  it('should update filter', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue({
      savedFilters: [
        {
          id: 'filter-1',
          name: 'Old Name',
          config: {
            filters: {
              search: '',
              projectIds: [],
              priorities: [],
              dueDate: { type: 'all', customStart: null, customEnd: null },
              statusIds: [],
              completion: 'all',
              repeatType: 'all',
              hasTime: 'all'
            }
          },
          createdAt: new Date().toISOString(),
          position: 0
        }
      ],
      total: 1,
      hasMore: false
    })

    const { result } = renderHook(() => useSavedFilters())

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    await act(async () => {
      result.current.updateFilter('filter-1', { name: 'New Name' })
    })

    expect(savedFiltersService.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'filter-1',
        name: 'New Name'
      })
    )
  })

  it('responds to saved-filter events and unsubscribes on cleanup', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue({
      savedFilters: [],
      total: 0,
      hasMore: false
    })
    const { result, unmount } = renderHook(() => useSavedFilters())

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    act(() => {
      savedFilterEvents.created[0]({
        savedFilter: createDbSavedFilter({ id: 'filter-event', name: 'Created' })
      })
    })
    expect(result.current.savedFilters.map((filter) => filter.name)).toContain('Created')

    act(() => {
      savedFilterEvents.updated[0]({
        id: 'filter-event',
        savedFilter: createDbSavedFilter({ id: 'filter-event', name: 'Updated' })
      })
    })
    expect(result.current.savedFilters.find((filter) => filter.id === 'filter-event')?.name).toBe(
      'Updated'
    )

    act(() => {
      savedFilterEvents.deleted[0]({ id: 'filter-event' })
    })
    expect(result.current.savedFilters).toEqual([])

    unmount()
    expect(savedFilterEvents.unsubCreated).toHaveBeenCalled()
    expect(savedFilterEvents.unsubUpdated).toHaveBeenCalled()
    expect(savedFilterEvents.unsubDeleted).toHaveBeenCalled()
    expect(syncedRecords.unsubscribe).toHaveBeenCalled()
  })

  it('updates saved-filter configs and persists starred toggles', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue({
      savedFilters: [
        createDbSavedFilter({
          id: 'filter-1',
          name: 'Existing',
          sort: { field: 'dueDate', direction: 'asc' },
          starred: false
        })
      ],
      total: 1,
      hasMore: false
    })

    const { result } = renderHook(() => useSavedFilters())

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    act(() => {
      result.current.updateFilter('filter-1', {
        filters: { ...defaultFilters, search: 'updated search' },
        sort: { field: 'priority', direction: 'desc' }
      })
    })

    await waitFor(() =>
      expect(savedFiltersService.update).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'filter-1',
          config: expect.objectContaining({
            filters: expect.objectContaining({ search: 'updated search' }),
            sort: { field: 'priority', direction: 'desc' }
          })
        })
      )
    )

    act(() => {
      result.current.toggleStar('filter-1')
    })

    expect(result.current.savedFilters[0].starred).toBe(true)
    // Only the flag: a rebuilt config would drop keys a newer build wrote.
    await waitFor(() =>
      expect(savedFiltersService.update).toHaveBeenLastCalledWith({
        id: 'filter-1',
        starred: true
      })
    )
  })

  it('handles saved-filter service failures and rolls back starred state', async () => {
    const { savedFiltersService } = await import('@/services/saved-filters-service')
    vi.mocked(savedFiltersService.list).mockResolvedValue({
      savedFilters: [createDbSavedFilter({ id: 'filter-1', name: 'Existing', starred: false })],
      total: 1,
      hasMore: false
    })
    vi.mocked(savedFiltersService.create).mockRejectedValueOnce(new Error('create failed'))
    vi.mocked(savedFiltersService.delete).mockRejectedValueOnce(new Error('delete failed'))
    vi.mocked(savedFiltersService.update).mockRejectedValueOnce(new Error('update failed'))
    vi.mocked(savedFiltersService.update).mockRejectedValueOnce(new Error('star failed'))

    const { result } = renderHook(() => useSavedFilters())

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false)
    })

    act(() => {
      void result.current.saveFilter('Bad Save', defaultFilters)
      void result.current.deleteFilter('filter-1')
      result.current.updateFilter('filter-1', { name: 'Bad Update' })
    })

    await waitFor(() => expect(savedFiltersService.create).toHaveBeenCalled())
    await waitFor(() => expect(savedFiltersService.delete).toHaveBeenCalled())
    await waitFor(() =>
      expect(savedFiltersService.update).toHaveBeenCalledWith({
        id: 'filter-1',
        name: 'Bad Update'
      })
    )

    act(() => {
      result.current.toggleStar('filter-1')
    })
    expect(result.current.savedFilters[0].starred).toBe(true)

    await waitFor(() => {
      expect(result.current.savedFilters[0].starred).toBe(false)
    })
  })
})

// ============================================================================
// Saved-filter mapper round-trip + backward compatibility (tags)
// ============================================================================

describe('saved-filter tags round-trip', () => {
  it('round-trips tags through the saved-filter mappers', () => {
    const filters = { ...defaultFilters, tags: ['MIT'] }
    const config = frontendToDbConfig(filters)
    expect(dbToFrontendFilter({ id: 'f1', name: 'n', config }).filters.tags).toEqual(['MIT'])
  })

  it('backfills tags via TaskFiltersSchema on the WRITE path only (create/update request parsing) — the read path does not use this schema, see next test', () => {
    const parsed = TaskFiltersSchema.parse({ search: '', projectIds: [], priorities: [] })
    expect(parsed.tags).toEqual([])
  })

  it('backfills tags when reading an old saved-filter row that predates the tags field (read path: main process casts the JSON column, it does not parse it, so dbToFrontendFilter must not assume tags is present)', () => {
    // createDbSavedFilter's config.filters intentionally omits `tags`, matching
    // rows written by builds before the tags field existed.
    const dbFilter = createDbSavedFilter()
    const result = dbToFrontendFilter(dbFilter)
    expect(result.filters.tags).toEqual([])
  })
})

describe('saved-filter location round-trip', () => {
  it('round-trips folders and notes through the mappers and the write-path schema', () => {
    const filters = { ...defaultFilters, folderPaths: ['Infra/House'], noteIds: ['n1'] }
    const config = frontendToDbConfig(filters)
    // The main process parses create/update requests with this schema; a key it
    // does not declare is stripped before the row is written.
    const written = { ...config, filters: TaskFiltersSchema.parse(config.filters) }
    const read = dbToFrontendFilter({ id: 'f1', name: 'n', config: written }).filters
    expect(read.folderPaths).toEqual(['Infra/House'])
    expect(read.noteIds).toEqual(['n1'])
  })

  it('reads a row written before the location filter existed as no location', () => {
    const result = dbToFrontendFilter(createDbSavedFilter())
    expect(result.filters.folderPaths).toEqual([])
    expect(result.filters.noteIds).toEqual([])
  })
})

describe('readPersistedFilterState', () => {
  beforeEach(() => {
    localStorageMock.clear()
  })

  it('backfills tags when reading a persisted filter written without them', () => {
    localStorage.setItem(
      FILTERS_STORAGE_KEY,
      JSON.stringify({ all: { filters: { search: '', projectIds: [], priorities: [] } } })
    )
    expect(readPersistedFilterState('all').tags).toEqual([])
  })
})

describe('loadSavedFilters', () => {
  beforeEach(() => {
    localStorageMock.clear()
  })

  it('backfills tags when reading a legacy savedTaskFilters entry that predates the tags field', () => {
    // Untyped object literal, matching createDbSavedFilter's approach: it
    // genuinely omits `tags`, mirroring rows written by builds before the
    // tags field existed. This key is read-only legacy storage (never
    // written by current code), reached via the DB-read catch fallback.
    const legacyEntry = {
      id: 'legacy-1',
      name: 'Legacy Filter',
      filters: { search: '', projectIds: [], priorities: [] },
      starred: false,
      createdAt: new Date().toISOString()
    }
    localStorage.setItem(SAVED_FILTERS_KEY, JSON.stringify([legacyEntry]))

    const result = loadSavedFilters()

    expect(result[0].filters.tags).toEqual([])
  })
})

describe('saved-filter expression', () => {
  it("applies a saved filter's rules to the task list", async () => {
    const { applyFiltersAndSort } = await import('@memry/domain-tasks/filtering')
    const expression = {
      match: 'all' as const,
      rules: [{ field: 'priority' as const, op: 'any' as const, values: ['high' as const] }]
    }
    const applied = dbToFrontendFilter({ ...createDbSavedFilter(), expression }).filters
    expect(applied.expression).toEqual(expression)

    const high = createMockTask({ id: 'high', priority: 'high' })
    const low = createMockTask({ id: 'low', priority: 'low' })
    const project = createMockProject({ id: 'project-1' })
    const shown = applyFiltersAndSort([high, low], applied, defaultSort, [project], new Date(), 1)
    expect(shown.map((task) => task.id)).toEqual(['high'])
  })
})
